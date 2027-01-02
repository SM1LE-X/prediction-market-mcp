import type { NormalizedMarket } from "../types.js";
import { extractMarketFeatures } from "./matcher.js";

export interface CanonicalEventInput {
  question: string;
  category?: string | null;
  closeTime?: string | null;
}

export interface CanonicalEventFingerprint {
  canonicalEventId: string;
  category: string;
  entitySlug: string;
  predicate: string;
  cutoffWindow: string;
  hash: string;
}

const MONTH_INDEX: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

const CRYPTO_ENTITIES = new Set([
  "bitcoin", "ethereum", "solana", "ripple", "dogecoin", "crypto", "usdc", "usdt", "coinbase", "binance", "defi", "eth", "btc", "sol",
]);

const MACRO_ENTITIES = new Set([
  "fed", "rates", "rate", "cpi", "inflation", "recession", "gdp", "unemployment", "payrolls", "treasury", "tariff", "tariffs", "sp500", "nasdaq", "oil", "gold",
]);

const POLITICS_ENTITIES = new Set([
  "trump", "jd_vance", "vance", "biden", "harris", "newsom", "desantis", "president", "presidential", "election", "senate", "house", "congress", "republican", "democratic", "nomination", "nominee", "governor", "prime", "minister", "parliament",
]);

const SPORTS_ENTITIES = new Set([
  "nba", "nfl", "mlb", "nhl", "ufc", "fifa", "ncaa", "super", "bowl", "world", "cup", "championship", "playoffs", "finals", "lakers", "celtics", "chiefs", "eagles", "yankees", "dodgers",
]);

const TECH_ENTITIES = new Set([
  "openai", "anthropic", "google", "apple", "nvidia", "tesla", "spacex", "meta", "microsoft", "gpt", "claude", "gemini", "agi", "starship", "ipo",
]);

const GENERIC_FILLER = new Set([
  "price", "prices", "value", "level", "close", "closing", "open", "opening", "trading",
  "trade", "chance", "odds", "resolve", "resolves", "official", "officially", "become",
  "becomes", "nominated", "nomination", "winner", "wins", "winning", "time", "year",
  "month", "date", "day", "week", "quarter", "target", "mark", "point", "points",
  "percent", "percentage", "basis", "dollar", "dollars", "usd", "usdc", "above", "below",
  "under", "over", "least", "more", "less", "than", "high", "low", "all", "record",
]);

function inferCanonicalCategory(rawCategory: string | null | undefined, entities: Set<string>): string {
  for (const e of entities) {
    if (CRYPTO_ENTITIES.has(e)) return "crypto";
  }
  for (const e of entities) {
    if (MACRO_ENTITIES.has(e)) return "macro";
  }
  for (const e of entities) {
    if (POLITICS_ENTITIES.has(e)) return "politics";
  }
  for (const e of entities) {
    if (SPORTS_ENTITIES.has(e)) return "sports";
  }
  for (const e of entities) {
    if (TECH_ENTITIES.has(e)) return "tech";
  }

  const c = (rawCategory ?? "").toLowerCase();
  if (/crypto|bitcoin|defi|web3|digital/.test(c)) return "crypto";
  if (/econ|macro|finan|fed|market|stock|commodit|rate/.test(c)) return "macro";
  if (/politic|elect|gov|world|geopolit/.test(c)) return "politics";
  if (/sport|nba|nfl|mlb|nhl|soccer|football|tennis|golf|mma|ufc/.test(c)) return "sports";
  if (/tech|ai|science|space|climate/.test(c)) return "tech";
  if (/culture|entertain|pop|movie|music|award/.test(c)) return "culture";
  return "general";
}

function formatCompactNumber(val: number): string {
  if (!Number.isFinite(val)) return "0";
  const abs = Math.abs(val);
  const sign = val < 0 ? "neg" : "";
  const fmt = (n: number) => Number(n.toFixed(2)).toString().replace(/\./g, "p");
  if (abs >= 1_000_000_000) return `${sign}${fmt(abs / 1_000_000_000)}b`;
  if (abs >= 1_000_000) return `${sign}${fmt(abs / 1_000_000)}m`;
  if (abs >= 1_000) return `${sign}${fmt(abs / 1_000)}k`;
  return `${sign}${fmt(abs)}`;
}

function buildEntitySlug(entities: Set<string>): string {
  const all = Array.from(entities)
    .map((e) => e.replace(/[^a-z0-9_]/g, "").replace(/_/g, "-"))
    .filter((e) => e.length >= 2);

  if (all.length === 0) return "unknown";

  const anchored = all.filter(
    (e) =>
      CRYPTO_ENTITIES.has(e.replace(/-/g, "_")) ||
      MACRO_ENTITIES.has(e.replace(/-/g, "_")) ||
      POLITICS_ENTITIES.has(e.replace(/-/g, "_")) ||
      SPORTS_ENTITIES.has(e.replace(/-/g, "_")) ||
      TECH_ENTITIES.has(e.replace(/-/g, "_"))
  );

  const nonFiller = all.filter((e) => !GENERIC_FILLER.has(e));
  const pool = anchored.length >= 2 ? anchored : nonFiller.length > 0 ? nonFiller : all;

  // Sort deterministically: anchored first (alphabetical), then remaining non-filler (alphabetical)
  const anchoredSet = new Set(anchored);
  const sorted = Array.from(new Set(pool)).sort((a, b) => {
    const aAnc = anchoredSet.has(a) ? 0 : 1;
    const bAnc = anchoredSet.has(b) ? 0 : 1;
    if (aAnc !== bAnc) return aAnc - bAnc;
    return a.localeCompare(b);
  });

  return sorted.slice(0, 3).join("-");
}

function buildPredicate(thresholds: number[], polarity: "positive" | "negative" | "neutral"): string {
  if (thresholds.length > 0) {
    const primary = formatCompactNumber(thresholds[0]!);
    if (polarity === "negative") return `lt-${primary}`;
    return `gte-${primary}`;
  }
  if (polarity === "negative") return "neg";
  if (polarity === "positive") return "pos";
  return "binary";
}

function buildCutoffWindow(
  years: Set<string>,
  months: Set<string>,
  closeTime?: string | null
): string {
  const sortedYears = Array.from(years).sort();
  const sortedMonths = Array.from(months)
    .map((m) => MONTH_INDEX[m])
    .filter((m): m is string => Boolean(m))
    .sort();

  if (sortedYears.length > 0 && sortedMonths.length > 0) {
    return `${sortedYears[0]}-${sortedMonths[0]}`;
  }
  if (sortedYears.length > 0) {
    return sortedYears[0]!;
  }
  if (closeTime && /^20[2-9]\d-\d{2}/.test(closeTime)) {
    return closeTime.slice(0, 7);
  }
  return "open";
}

/**
 * Pure-JS deterministic 32-bit FNV-1a hash (zero Node crypto dependency; Cloudflare Workers safe).
 */
function fnv1aHex6(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

/**
 * Compute a deterministic, collision-resistant Canonical Event ID across venues:
 * evt:<category>:<entity-slug>:<threshold-or-predicate>:<cutoff-YYYY-MM|YYYY>:<hash6>
 */
export function computeCanonicalEventId(input: CanonicalEventInput): CanonicalEventFingerprint {
  const features = extractMarketFeatures(input.question, input.closeTime);
  const category = inferCanonicalCategory(input.category, features.entities);
  const entitySlug = buildEntitySlug(features.entities);
  const predicate = buildPredicate(features.thresholds, features.polarity);
  const cutoffWindow = buildCutoffWindow(features.years, features.months, input.closeTime);

  const canonicalKey = `${category}|${entitySlug}|${predicate}|${cutoffWindow}`;
  const hash = fnv1aHex6(canonicalKey);
  const canonicalEventId = `evt:${category}:${entitySlug}:${predicate}:${cutoffWindow}:${hash}`;

  return {
    canonicalEventId,
    category,
    entitySlug,
    predicate,
    cutoffWindow,
    hash,
  };
}

export function canonicalizeMarket(market: Pick<NormalizedMarket, "question" | "category" | "closeTime">): CanonicalEventFingerprint {
  return computeCanonicalEventId({
    question: market.question,
    category: market.category,
    closeTime: market.closeTime,
  });
}
