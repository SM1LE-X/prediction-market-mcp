import type { VenueId } from "../types.js";
import { computeCanonicalEventId } from "./ontology.js";
import { round } from "./quant.js";

export interface ResolutionContractSpec {
  venue: VenueId;
  marketId?: string;
  question: string;
  category?: string | null;
  resolutionRules?: string | null;
  resolutionSource?: string | null;
  closeTime?: string | null;
}

export type ResolutionVerdict = "IDENTICAL" | "TIMING_GAP" | "DIVERGENCE_TRAP";

export interface ResolutionClauseDiff {
  dimension: "oracle" | "primary_source" | "cutoff" | "trigger_boundary" | "void_tie_handling";
  venueA: string;
  venueB: string;
  status: "match" | "warning" | "conflict";
  detail: string;
}

export interface ResolutionRiskDiffResult {
  verdict: ResolutionVerdict;
  arbSafe: boolean;
  riskScore: number;
  canonicalEventId: string;
  canonicalEventIdB: string;
  sameCanonicalEvent: boolean;
  cutoffDeltaHours: number | null;
  clauses: ResolutionClauseDiff[];
  summary: string;
}

interface ExtractedClauses {
  oracle: string;
  primarySource: string;
  triggerMode: "intraday_touch" | "period_close" | "event_occurrence";
  boundaryInequality: "gte" | "gt" | "unspecified";
  voidHandling: "split_50_50" | "refund_void" | "rollover_postponed" | "resolves_no" | "unspecified";
  cutoffIso: string | null;
}

function extractOracle(venue: VenueId, text: string): string {
  if (/\buma\b|optimistic oracle/i.test(text)) return "uma_optimistic_oracle";
  if (/\bcftc\b|kalshi\s+(exchange|determination|clearing)|designated contract market/i.test(text)) {
    return "cftc_exchange_determination";
  }
  if (/\bpyth\b|chainlink|on-?chain\s+oracle/i.test(text)) return "onchain_price_oracle";
  if (/creator\s+resol|manifold\s+creator/i.test(text)) return "creator_resolution";
  // Venue defaults when rules do not explicitly state an alternate oracle
  if (venue === "polymarket") return "uma_optimistic_oracle";
  if (venue === "kalshi") return "cftc_exchange_determination";
  if (venue === "limitless") return "onchain_price_oracle";
  return "creator_resolution";
}

function extractPrimarySource(text: string): string {
  // Distinguish official inauguration / certification from media / AP election calls
  if (/inaugurat|sworn\s+in|takes?\s+office|electoral\s+college\s+certif|congress\s+certif|officially\s+certified\s+by\s+congress/i.test(text)) {
    return "official_certification_or_inauguration";
  }
  if (/associated\s+press|\bap\b\s+(call|race|projec)|major\s+(news|media)\s+(networks?|outlets?)|fox\s+news|nbc|cnn|consensus\s+media\s+call/i.test(text)) {
    return "ap_media_call";
  }
  if (/bureau\s+of\s+labor\s+statistics|\bbls\b|bls\.gov|cpi-?u/i.test(text)) {
    return "bls_official";
  }
  if (/federal\s+reserve|\bfomc\b|federalreserve\.gov/i.test(text)) {
    return "fed_fomc_official";
  }
  if (/\bsec\b|sec\.gov|edgar\s+filing/i.test(text)) {
    return "sec_official";
  }
  if (/cf\s+benchmarks|\bbrti\b|cme\s+cf/i.test(text)) {
    return "cf_benchmarks_brti";
  }
  if (/binance/i.test(text)) {
    return "binance_spot";
  }
  if (/coinbase/i.test(text)) {
    return "coinbase_spot";
  }
  if (/coingecko|coinmarketcap/i.test(text)) {
    return "coingecko_cmc";
  }
  if (/nba\.com|nfl\.com|mlb\.com|nhl\.com|espn|official\s+(league|box\s+score)|fifa/i.test(text)) {
    return "official_league_box_score";
  }
  return "unspecified";
}

function extractTriggerMode(text: string): ExtractedClauses["triggerMode"] {
  if (/at\s+any\s+(point|time)|intraday|1-?minute\s+candle|trades?\s+at\s+or\s+above|touches?|reaches?\s+at\s+any/i.test(text)) {
    return "intraday_touch";
  }
  if (/closing\s+price|daily\s+close|official\s+close|at\s+expiration|settlement\s+price\s+at|4:00\s*pm\s*et|12:00\s*(pm|utc)\s*(close|utc)/i.test(text)) {
    return "period_close";
  }
  return "event_occurrence";
}

function extractBoundaryInequality(text: string): ExtractedClauses["boundaryInequality"] {
  if (/strictly\s+(above|greater|more|over)|greater\s+than\s+(?!or\s+equal)|\b>\s*\$?\d/i.test(text)) {
    return "gt";
  }
  if (/at\s+or\s+above|greater\s+than\s+or\s+equal|at\s+least|\bor\s+more\b|\bor\s+above\b|>=|≥/i.test(text)) {
    return "gte";
  }
  return "unspecified";
}

function extractVoidHandling(text: string): ExtractedClauses["voidHandling"] {
  if (/50-?50|50\/50|resolves?\s+(to\s+)?50%|split\s+evenly/i.test(text)) {
    return "split_50_50";
  }
  if (/refund|void(ed)?|cancel(led|ed)?\s+(and\s+)?(void|refund)|resolves?\s+(to\s+)?n\/a|invalidated/i.test(text)) {
    return "refund_void";
  }
  if (/postponed|rescheduled|roll(s|ed)?\s+over|extends?\s+to\s+the\s+new\s+date/i.test(text)) {
    return "rollover_postponed";
  }
  if (/if\s+(cancel(led|ed)?|postponed|not\s+held)[^.]{0,60}resolves?\s+(to\s+)?no/i.test(text)) {
    return "resolves_no";
  }
  return "unspecified";
}

export function extractResolutionClauses(spec: ResolutionContractSpec): ExtractedClauses {
  const combined = [spec.question, spec.resolutionSource ?? "", spec.resolutionRules ?? ""].join(" ");
  return {
    oracle: extractOracle(spec.venue, combined),
    primarySource: extractPrimarySource(combined),
    triggerMode: extractTriggerMode(combined),
    boundaryInequality: extractBoundaryInequality(combined),
    voidHandling: extractVoidHandling(combined),
    cutoffIso: spec.closeTime ?? null,
  };
}

function computeCutoffDeltaHours(isoA: string | null, isoB: string | null): number | null {
  if (!isoA || !isoB) return null;
  const tA = Date.parse(isoA);
  const tB = Date.parse(isoB);
  if (!Number.isFinite(tA) || !Number.isFinite(tB)) return null;
  return round(Math.abs(tA - tB) / 3_600_000, 2);
}

/**
 * Deterministic Resolution-Risk Diff Engine.
 * Audits settlement authority, primary data source, cutoff delta, trigger/boundary semantics,
 * and void/tie handling between two contracts and emits ONE unambiguous arb-safety verdict.
 */
export function diffResolutionRisk(
  specA: ResolutionContractSpec,
  specB: ResolutionContractSpec
): ResolutionRiskDiffResult {
  const fpA = computeCanonicalEventId({
    question: specA.question,
    category: specA.category,
    closeTime: specA.closeTime,
  });
  const fpB = computeCanonicalEventId({
    question: specB.question,
    category: specB.category,
    closeTime: specB.closeTime,
  });

  const cA = extractResolutionClauses(specA);
  const cB = extractResolutionClauses(specB);
  const cutoffDeltaHours = computeCutoffDeltaHours(cA.cutoffIso, cB.cutoffIso);

  const clauses: ResolutionClauseDiff[] = [];
  let riskScore = 0;
  let hasDivergenceTrap = false;
  let hasTimingGap = false;

  // 1. Primary data source
  if (cA.primarySource !== "unspecified" && cB.primarySource !== "unspecified") {
    if (cA.primarySource === cB.primarySource) {
      clauses.push({
        dimension: "primary_source",
        venueA: cA.primarySource,
        venueB: cB.primarySource,
        status: "match",
        detail: `Both contracts anchor settlement on ${cA.primarySource}.`,
      });
    } else {
      hasDivergenceTrap = true;
      riskScore += 45;
      clauses.push({
        dimension: "primary_source",
        venueA: cA.primarySource,
        venueB: cB.primarySource,
        status: "conflict",
        detail: `Settlement source divergence: ${specA.venue} uses ${cA.primarySource} while ${specB.venue} uses ${cB.primarySource}.`,
      });
    }
  } else if (cA.primarySource !== cB.primarySource) {
    riskScore += 18;
    clauses.push({
      dimension: "primary_source",
      venueA: cA.primarySource,
      venueB: cB.primarySource,
      status: "warning",
      detail: `Only one venue explicitly specifies its primary data source (${cA.primarySource} vs ${cB.primarySource}).`,
    });
  } else {
    clauses.push({
      dimension: "primary_source",
      venueA: "unspecified",
      venueB: "unspecified",
      status: "warning",
      detail: "Neither contract explicitly named a standard primary source in the provided text.",
    });
    riskScore += 10;
  }

  // 2. Oracle / settlement authority
  if (cA.oracle === cB.oracle) {
    clauses.push({
      dimension: "oracle",
      venueA: cA.oracle,
      venueB: cB.oracle,
      status: "match",
      detail: `Matching settlement authority (${cA.oracle}).`,
    });
  } else {
    const primaryAligned = cA.primarySource !== "unspecified" && cA.primarySource === cB.primarySource;
    if (primaryAligned) {
      riskScore += 8;
      clauses.push({
        dimension: "oracle",
        venueA: cA.oracle,
        venueB: cB.oracle,
        status: "warning",
        detail: `Different adjudication rails (${cA.oracle} vs ${cB.oracle}), mitigated by identical primary source (${cA.primarySource}).`,
      });
    } else {
      hasDivergenceTrap = true;
      riskScore += 35;
      clauses.push({
        dimension: "oracle",
        venueA: cA.oracle,
        venueB: cB.oracle,
        status: "conflict",
        detail: `Oracle authority conflict (${cA.oracle} vs ${cB.oracle}) without a shared explicit primary source.`,
      });
    }
  }

  // 3. Trigger & boundary semantics
  const triggerStrA = `${cA.triggerMode}:${cA.boundaryInequality}`;
  const triggerStrB = `${cB.triggerMode}:${cB.boundaryInequality}`;
  const triggerConflict =
    (cA.triggerMode === "intraday_touch" && cB.triggerMode === "period_close") ||
    (cA.triggerMode === "period_close" && cB.triggerMode === "intraday_touch");
  const boundaryConflict =
    (cA.boundaryInequality === "gte" && cB.boundaryInequality === "gt") ||
    (cA.boundaryInequality === "gt" && cB.boundaryInequality === "gte");

  if (triggerConflict || boundaryConflict) {
    hasDivergenceTrap = true;
    riskScore += 40;
    clauses.push({
      dimension: "trigger_boundary",
      venueA: triggerStrA,
      venueB: triggerStrB,
      status: "conflict",
      detail: triggerConflict
        ? `Trigger semantics clash: intraday touch vs period close (${triggerStrA} vs ${triggerStrB}).`
        : `Boundary inequality clash: inclusive (>=) vs strict (>) at exact threshold.`,
    });
  } else {
    clauses.push({
      dimension: "trigger_boundary",
      venueA: triggerStrA,
      venueB: triggerStrB,
      status: "match",
      detail: `Trigger & boundary semantics compatible (${triggerStrA}).`,
    });
  }

  // 4. Void / postponement / tie handling
  if (cA.voidHandling !== "unspecified" && cB.voidHandling !== "unspecified") {
    if (cA.voidHandling === cB.voidHandling) {
      clauses.push({
        dimension: "void_tie_handling",
        venueA: cA.voidHandling,
        venueB: cB.voidHandling,
        status: "match",
        detail: `Matching void/postponement rule (${cA.voidHandling}).`,
      });
    } else {
      hasDivergenceTrap = true;
      riskScore += 35;
      clauses.push({
        dimension: "void_tie_handling",
        venueA: cA.voidHandling,
        venueB: cB.voidHandling,
        status: "conflict",
        detail: `Void/cancellation asymmetry: ${specA.venue} uses ${cA.voidHandling} while ${specB.venue} uses ${cB.voidHandling}.`,
      });
    }
  } else {
    clauses.push({
      dimension: "void_tie_handling",
      venueA: cA.voidHandling,
      venueB: cB.voidHandling,
      status: cA.voidHandling === cB.voidHandling ? "match" : "warning",
      detail: `Void/postponement rules: ${cA.voidHandling} vs ${cB.voidHandling}.`,
    });
    if (cA.voidHandling !== cB.voidHandling) riskScore += 10;
  }

  // 5. Cutoff & expiry delta
  if (cutoffDeltaHours === null) {
    clauses.push({
      dimension: "cutoff",
      venueA: cA.cutoffIso ?? "unknown",
      venueB: cB.cutoffIso ?? "unknown",
      status: "warning",
      detail: "At least one contract is missing an ISO closeTime for exact cutoff comparison.",
    });
    riskScore += 8;
  } else if (cutoffDeltaHours > 1) {
    hasTimingGap = true;
    riskScore += cutoffDeltaHours >= 24 ? 35 : 22;
    clauses.push({
      dimension: "cutoff",
      venueA: cA.cutoffIso!,
      venueB: cB.cutoffIso!,
      status: cutoffDeltaHours >= 24 ? "conflict" : "warning",
      detail: `Cutoff timestamps diverge by ${cutoffDeltaHours}h (${cA.cutoffIso} vs ${cB.cutoffIso}), creating settlement window risk.`,
    });
  } else {
    clauses.push({
      dimension: "cutoff",
      venueA: cA.cutoffIso!,
      venueB: cB.cutoffIso!,
      status: "match",
      detail: `Cutoffs aligned within ${cutoffDeltaHours}h.`,
    });
  }

  const clampedScore = Math.min(100, Math.max(0, Math.round(riskScore)));

  let verdict: ResolutionVerdict = "IDENTICAL";
  if (hasDivergenceTrap) {
    verdict = "DIVERGENCE_TRAP";
  } else if (hasTimingGap) {
    verdict = "TIMING_GAP";
  }

  const arbSafe = verdict === "IDENTICAL";
  const conflictDetails = clauses.filter((c) => c.status === "conflict").map((c) => c.detail);

  const summary =
    verdict === "IDENTICAL"
      ? `IDENTICAL (arbSafe=true, risk=${clampedScore}/100): Settlement rules, trigger semantics, and cutoff windows align across ${specA.venue} and ${specB.venue}.`
      : verdict === "TIMING_GAP"
        ? `TIMING_GAP (arbSafe=false, risk=${clampedScore}/100): Cutoffs diverge by ${cutoffDeltaHours}h between ${specA.venue} and ${specB.venue}; an event occurring inside the gap pays one leg and loses the other.`
        : `DIVERGENCE_TRAP (arbSafe=false, risk=${clampedScore}/100): ${conflictDetails[0] ?? "Material settlement rule conflict between venues."}`;

  return {
    verdict,
    arbSafe,
    riskScore: clampedScore,
    canonicalEventId: fpA.canonicalEventId,
    canonicalEventIdB: fpB.canonicalEventId,
    sameCanonicalEvent: fpA.canonicalEventId === fpB.canonicalEventId,
    cutoffDeltaHours,
    clauses,
    summary,
  };
}
