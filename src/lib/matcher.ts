import type { NormalizedMarket } from "../types.js";
import { round } from "./quant.js";

export interface MarketMatchEvaluation {
  matched: boolean;
  confidence: number;
  matchReasons: string[];
  rejectionReason?: string;
  resolutionRiskWarning?: string;
  priceDivergenceBps: number;
}

const STOPWORDS = new Set([
  "will", "the", "a", "an", "in", "on", "of", "to", "by", "for", "be", "is", "are",
  "at", "or", "and", "before", "after", "through", "between", "this", "that", "any",
  "yes", "no", "market", "win", "does", "do", "has", "have", "get", "hit", "reach",
  "exceed", "end", "next", "first", "last", "new", "their", "his", "her", "its", "from", "with",
]);

const ENTITY_ALIASES: Record<string, string> = {
  btc: "bitcoin",
  eth: "ethereum",
  sol: "solana",
  xrp: "ripple",
  "j.d.": "jd",
  "jd vance": "jd_vance",
  "donald trump": "trump",
  fomc: "fed",
  "federal reserve": "fed",
  "interest rates": "rates",
  us: "usa",
  "u.s.": "usa",
  "united states": "usa",
  gop: "republican",
  dem: "democratic",
  democrat: "democratic",
};

const NEGATION_RE = /\b(not|never|fail|fails|no change|below|under|less than|decrease|cut|down)\b/i;
const POSITIVE_DIR_RE = /\b(above|over|more than|increase|hike|raise|up|reach|exceed|at least)\b/i;

export interface ExtractedMarketFeatures {
  entities: Set<string>;
  years: Set<string>;
  months: Set<string>;
  thresholds: number[];
  polarity: "negative" | "positive" | "neutral";
}

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

function normalizeText(raw: string): string {
  let s = raw.toLowerCase().replace(/['’]/g, "");
  for (const [alias, canonical] of Object.entries(ENTITY_ALIASES)) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(`\\b${escaped}\\b`, "g"), canonical);
  }
  return s;
}

function extractThresholds(text: string): number[] {
  const found: number[] = [];
  const regex = /\$?(\d+(?:,\d{3})*(?:\.\d+)?)\s*(k|m|b|%|bps|bp)?\b/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const rawNum = Number(match[1]!.replace(/,/g, ""));
    if (!Number.isFinite(rawNum)) continue;
    const suffix = (match[2] ?? "").toLowerCase();
    if (!suffix && rawNum >= 2020 && rawNum <= 2099 && Number.isInteger(rawNum)) continue;
    let mult = 1;
    if (suffix === "k") mult = 1_000;
    else if (suffix === "m") mult = 1_000_000;
    else if (suffix === "b") mult = 1_000_000_000;
    const val = rawNum * mult;
    if (suffix || rawNum >= 50 || match[0].startsWith("$")) {
      found.push(val);
    }
  }
  return Array.from(new Set(found)).sort((a, b) => a - b);
}

export function extractMarketFeatures(question: string, closeTime?: string | null): ExtractedMarketFeatures {
  const norm = normalizeText(question);

  const years = new Set<string>();
  for (const m of norm.matchAll(/\b(20[2-9]\d)\b/g)) {
    years.add(m[1]!);
  }
  if (years.size === 0 && closeTime) {
    const y = closeTime.slice(0, 4);
    if (/^20[2-9]\d$/.test(y)) years.add(y);
  }

  const months = new Set<string>();
  for (const mo of MONTHS) {
    if (norm.includes(mo) || new RegExp(`\\b${mo.slice(0, 3)}\\b`).test(norm)) {
      months.add(mo);
    }
  }

  const thresholds = extractThresholds(norm);

  let polarity: ExtractedMarketFeatures["polarity"] = "neutral";
  if (NEGATION_RE.test(norm)) polarity = "negative";
  else if (POSITIVE_DIR_RE.test(norm)) polarity = "positive";

  // Strip numeric threshold tokens like 150k / 150000 / 25bps before building entity set
  const stripped = norm.replace(/\$?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:k|m|b|%|bps|bp)?\b/gi, " ");
  const words = stripped
    .replace(/[^a-z0-9_\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w) && !MONTHS.includes(w) && !MONTHS.some((m) => m.slice(0, 3) === w));

  return {
    entities: new Set(words),
    years,
    months,
    thresholds,
    polarity,
  };
}

export function evaluateMarketMatch(a: NormalizedMarket, b: NormalizedMarket): MarketMatchEvaluation {
  const pA = a.outcomes[0]?.price ?? 0;
  const pB = b.outcomes[0]?.price ?? 0;
  const priceDivergenceBps = Math.round(Math.abs(pA - pB) * 10_000);

  const fa = extractMarketFeatures(a.question, a.closeTime);
  const fb = extractMarketFeatures(b.question, b.closeTime);

  // 1. Strict year compatibility
  let yearMatched = false;
  if (fa.years.size > 0 && fb.years.size > 0) {
    const sharedYear = [...fa.years].some((y) => fb.years.has(y));
    if (!sharedYear) {
      return {
        matched: false,
        confidence: 0,
        matchReasons: [],
        rejectionReason: `Incompatible target years: [${[...fa.years].join(",")}] vs [${[...fb.years].join(",")}]`,
        priceDivergenceBps,
      };
    }
    yearMatched = true;
  }

  // 2. Strict numeric threshold compatibility
  let thresholdMatched = false;
  if (fa.thresholds.length > 0 && fb.thresholds.length > 0) {
    thresholdMatched = fa.thresholds.some((ta) =>
      fb.thresholds.some((tb) => Math.abs(ta - tb) <= Math.max(1e-6, Math.max(ta, tb) * 0.01))
    );
    if (!thresholdMatched) {
      return {
        matched: false,
        confidence: 0,
        matchReasons: [],
        rejectionReason: `Incompatible numeric thresholds: [${fa.thresholds.join(",")}] vs [${fb.thresholds.join(",")}]`,
        priceDivergenceBps,
      };
    }
  }

  // 3. Polarity conflict check
  if (
    (fa.polarity === "positive" && fb.polarity === "negative") ||
    (fa.polarity === "negative" && fb.polarity === "positive")
  ) {
    return {
      matched: false,
      confidence: 0,
      matchReasons: [],
      rejectionReason: `Opposite market polarity: ${fa.polarity} vs ${fb.polarity}`,
      priceDivergenceBps,
    };
  }

  // 4. Month compatibility
  let sharedMonths: string[] = [];
  if (fa.months.size > 0 && fb.months.size > 0) {
    sharedMonths = [...fa.months].filter((m) => fb.months.has(m));
    if (sharedMonths.length === 0) {
      return {
        matched: false,
        confidence: 0,
        matchReasons: [],
        rejectionReason: `Incompatible months: [${[...fa.months].join(",")}] vs [${[...fb.months].join(",")}]`,
        priceDivergenceBps,
      };
    }
  }

  // 5. Entity overlap
  const sharedEntities: string[] = [];
  for (const e of fa.entities) {
    if (fb.entities.has(e)) sharedEntities.push(e);
  }
  const minEntities = thresholdMatched && yearMatched ? 1 : 2;
  if (sharedEntities.length < minEntities) {
    return {
      matched: false,
      confidence: 0,
      matchReasons: [],
      rejectionReason: `Insufficient shared entities (${sharedEntities.length} < ${minEntities})`,
      priceDivergenceBps,
    };
  }

  const unionSize = fa.entities.size + fb.entities.size - sharedEntities.length;
  const jaccard = unionSize > 0 ? sharedEntities.length / unionSize : 0;
  const containment = sharedEntities.length / Math.min(fa.entities.size, fb.entities.size);

  let confidence = 0.55 * jaccard + 0.35 * containment;
  const matchReasons: string[] = [`shared_entities: ${sharedEntities.slice(0, 6).join(", ")}`];

  if (yearMatched) {
    confidence += 0.08;
    matchReasons.push(`year_match: ${[...fa.years].filter((y) => fb.years.has(y)).join(",")}`);
  }
  if (thresholdMatched) {
    confidence += 0.14;
    matchReasons.push(`threshold_match: ${fa.thresholds.join(",")}`);
  }
  if (sharedMonths.length > 0) {
    confidence += 0.06;
    matchReasons.push(`month_match: ${sharedMonths.join(",")}`);
  }

  confidence = Math.min(0.99, round(confidence, 3));
  const matched = confidence >= 0.58 && (jaccard >= 0.38 || (thresholdMatched && yearMatched && jaccard >= 0.25));

  const warnings: string[] = [];
  if (a.role === "sentiment_signal" || b.role === "sentiment_signal") {
    warnings.push("One venue is play-money Mana (sentiment only, not real-money arb).");
  }
  if (a.closeTime && b.closeTime) {
    const diffDays = Math.abs(Date.parse(a.closeTime) - Date.parse(b.closeTime)) / 86_400_000;
    if (Number.isFinite(diffDays) && diffDays > 2) {
      warnings.push(`Close dates differ by ${Math.round(diffDays)} days (${a.closeTime.slice(0, 10)} vs ${b.closeTime.slice(0, 10)}).`);
    }
  }
  if (a.venue !== b.venue) {
    warnings.push("Verify settlement oracle & exact wording before sizing cross-venue positions.");
  }

  return {
    matched,
    confidence,
    matchReasons,
    ...(matched ? {} : { rejectionReason: `Confidence ${confidence} below 0.58 threshold` }),
    ...(warnings.length > 0 ? { resolutionRiskWarning: warnings.join(" ") } : {}),
    priceDivergenceBps,
  };
}
