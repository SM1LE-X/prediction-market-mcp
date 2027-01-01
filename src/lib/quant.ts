import type { OrderbookLevel } from "../types.js";

export type OddsFormat = "american" | "decimal" | "implied";

export function round(value: number, decimals = 6): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/** Convert any supported odds format into raw implied probability in (0, 1). */
export function oddsToImpliedProbability(value: number, format: OddsFormat): number {
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid odds value: ${value}`);
  }
  switch (format) {
    case "implied": {
      const p = value > 1 && value <= 100 ? value / 100 : value;
      if (p <= 0 || p >= 1) {
        throw new Error(`Implied probability must be strictly between 0 and 1 (or 0 and 100%), got ${value}`);
      }
      return p;
    }
    case "decimal": {
      if (value <= 1) {
        throw new Error(`Decimal odds must be > 1.0, got ${value}`);
      }
      return 1 / value;
    }
    case "american": {
      if (value === 0 || (value > -100 && value < 100)) {
        throw new Error(`American odds must be <= -100 or >= +100, got ${value}`);
      }
      return value < 0 ? -value / (-value + 100) : 100 / (value + 100);
    }
  }
}

export function probabilityToDecimalOdds(p: number): number | null {
  if (!Number.isFinite(p) || p <= 0 || p > 1) return null;
  return round(1 / p, 4);
}

export function probabilityToAmericanOdds(p: number): number | null {
  if (!Number.isFinite(p) || p <= 0 || p >= 1) return null;
  if (p >= 0.5) {
    return Math.round((-100 * p) / (1 - p));
  }
  return Math.round((100 * (1 - p)) / p);
}

export interface DevigOutcomeResult {
  label: string;
  rawImplied: number;
  proportionalFairProb: number;
  powerFairProb: number;
  fairAmericanOdds: number | null;
  fairDecimalOdds: number | null;
}

export interface DevigResult {
  methodNote: string;
  overround: number;
  holdPct: number;
  outcomes: DevigOutcomeResult[];
  edgeAnalysis?: {
    targetOutcome: string;
    marketPrice: number;
    fairProbPower: number;
    fairProbProportional: number;
    edgeBpsPower: number;
    evPctPower: number;
    edgeBpsProportional: number;
    evPctProportional: number;
  };
}

/**
 * Power method (Shin-equivalent favorite-longshot bias adjustment):
 * Finds exponent k > 0 such that sum(p_i^k) = 1 using bisection.
 */
function solvePowerExponent(rawProbs: number[]): number {
  const sum = rawProbs.reduce((acc, p) => acc + p, 0);
  if (Math.abs(sum - 1) < 1e-12) return 1;

  // If sum > 1 (normal bookmaker vig), k > 1 shrinks probabilities.
  // If sum < 1 (negative hold / arb), 0 < k < 1 expands probabilities.
  let lo = sum > 1 ? 1 : 1e-4;
  let hi = sum > 1 ? 20 : 1;

  // Expand upper bound if vig is extreme
  if (sum > 1) {
    while (rawProbs.reduce((acc, p) => acc + Math.pow(p, hi), 0) > 1 && hi < 200) {
      hi *= 2;
    }
  }

  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    const val = rawProbs.reduce((acc, p) => acc + Math.pow(p, mid), 0);
    if (Math.abs(val - 1) < 1e-12) return mid;
    if (val > 1) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

export function devigOdds(params: {
  odds: number[];
  format: OddsFormat;
  labels?: string[];
  targetMarketPrice?: number;
  targetOutcomeIndex?: number;
}): DevigResult {
  if (params.odds.length < 2) {
    throw new Error("At least 2 outcomes are required to de-vig a market");
  }

  const rawProbs = params.odds.map((o) => oddsToImpliedProbability(o, params.format));
  const overround = rawProbs.reduce((acc, p) => acc + p, 0);
  const holdPct = ((overround - 1) / overround) * 100;

  const propProbs = rawProbs.map((p) => p / overround);
  const k = solvePowerExponent(rawProbs);
  const powerProbsRaw = rawProbs.map((p) => Math.pow(p, k));
  const powerSum = powerProbsRaw.reduce((acc, p) => acc + p, 0);
  const powerProbs = powerProbsRaw.map((p) => p / powerSum);

  const outcomes: DevigOutcomeResult[] = rawProbs.map((raw, idx) => {
    const label = params.labels?.[idx] ?? (params.odds.length === 2 ? (idx === 0 ? "Yes / Side A" : "No / Side B") : `Outcome ${idx + 1}`);
    const pPower = powerProbs[idx] ?? 0;
    const pProp = propProbs[idx] ?? 0;
    return {
      label,
      rawImplied: round(raw, 6),
      proportionalFairProb: round(pProp, 6),
      powerFairProb: round(pPower, 6),
      fairAmericanOdds: probabilityToAmericanOdds(pPower),
      fairDecimalOdds: probabilityToDecimalOdds(pPower),
    };
  });

  let edgeAnalysis: DevigResult["edgeAnalysis"];
  if (params.targetMarketPrice !== undefined) {
    const price = params.targetMarketPrice;
    if (price <= 0 || price >= 1) {
      throw new Error(`targetMarketPrice must be strictly between 0 and 1, got ${price}`);
    }
    const idx = params.targetOutcomeIndex ?? 0;
    const outcome = outcomes[idx];
    if (!outcome) {
      throw new Error(`targetOutcomeIndex ${idx} is out of bounds for ${outcomes.length} outcomes`);
    }
    const pPower = outcome.powerFairProb;
    const pProp = outcome.proportionalFairProb;
    edgeAnalysis = {
      targetOutcome: outcome.label,
      marketPrice: round(price, 6),
      fairProbPower: pPower,
      fairProbProportional: pProp,
      edgeBpsPower: Math.round((pPower - price) * 10_000),
      evPctPower: round(((pPower / price) - 1) * 100, 3),
      edgeBpsProportional: Math.round((pProp - price) * 10_000),
      evPctProportional: round(((pProp / price) - 1) * 100, 3),
    };
  }

  return {
    methodNote: `Power de-vig (k=${round(k, 4)}) adjusts for favorite-longshot bias; proportional normalizes linearly.`,
    overround: round(overround, 6),
    holdPct: round(holdPct, 3),
    outcomes,
    ...(edgeAnalysis ? { edgeAnalysis } : {}),
  };
}

export interface SweepFillLevel {
  price: number;
  sharesFilled: number;
  usdSpent: number;
}

export interface SweepSimulationResult {
  requestedUsd: number;
  filledUsd: number;
  unfilledUsd: number;
  fullyFilled: boolean;
  sharesFilled: number;
  bestPrice: number | null;
  worstFillPrice: number | null;
  vwapPrice: number | null;
  priceImpactBps: number | null;
  maxPayoutUsd: number;
  expectedProfitIfWinUsd: number;
  levelsConsumed: number;
  fills: SweepFillLevel[];
}

/**
 * Simulate sweeping ask levels (sorted ascending by price) with a USD notional budget.
 */
export function simulateOrderbookSweep(asks: OrderbookLevel[], usdSize: number): SweepSimulationResult {
  if (!Number.isFinite(usdSize) || usdSize <= 0) {
    throw new Error(`usd_size must be a positive number, got ${usdSize}`);
  }

  const sortedAsks = [...asks].filter((l) => l.price > 0 && l.size > 0).sort((a, b) => a.price - b.price);
  if (sortedAsks.length === 0) {
    return {
      requestedUsd: round(usdSize, 2),
      filledUsd: 0,
      unfilledUsd: round(usdSize, 2),
      fullyFilled: false,
      sharesFilled: 0,
      bestPrice: null,
      worstFillPrice: null,
      vwapPrice: null,
      priceImpactBps: null,
      maxPayoutUsd: 0,
      expectedProfitIfWinUsd: 0,
      levelsConsumed: 0,
      fills: [],
    };
  }

  let remainingUsd = usdSize;
  let totalShares = 0;
  let totalSpent = 0;
  const fills: SweepFillLevel[] = [];

  for (const level of sortedAsks) {
    if (remainingUsd <= 1e-9) break;
    const levelCapacityUsd = level.price * level.size;
    if (levelCapacityUsd <= remainingUsd) {
      fills.push({
        price: round(level.price, 6),
        sharesFilled: round(level.size, 6),
        usdSpent: round(levelCapacityUsd, 4),
      });
      totalShares += level.size;
      totalSpent += levelCapacityUsd;
      remainingUsd -= levelCapacityUsd;
    } else {
      const shares = remainingUsd / level.price;
      fills.push({
        price: round(level.price, 6),
        sharesFilled: round(shares, 6),
        usdSpent: round(remainingUsd, 4),
      });
      totalShares += shares;
      totalSpent += remainingUsd;
      remainingUsd = 0;
    }
  }

  const bestPrice = sortedAsks[0]?.price ?? null;
  const worstFillPrice = fills.length > 0 ? (fills[fills.length - 1]?.price ?? null) : null;
  const vwapPrice = totalShares > 0 ? totalSpent / totalShares : null;
  const priceImpactBps =
    bestPrice !== null && vwapPrice !== null ? Math.round((vwapPrice - bestPrice) * 10_000) : null;

  return {
    requestedUsd: round(usdSize, 2),
    filledUsd: round(totalSpent, 2),
    unfilledUsd: round(Math.max(0, remainingUsd), 2),
    fullyFilled: remainingUsd <= 1e-6,
    sharesFilled: round(totalShares, 4),
    bestPrice: bestPrice !== null ? round(bestPrice, 6) : null,
    worstFillPrice: worstFillPrice !== null ? round(worstFillPrice, 6) : null,
    vwapPrice: vwapPrice !== null ? round(vwapPrice, 6) : null,
    priceImpactBps,
    maxPayoutUsd: round(totalShares, 2),
    expectedProfitIfWinUsd: round(totalShares - totalSpent, 2),
    levelsConsumed: fills.length,
    fills,
  };
}

export interface ArbitrageLeg {
  venue: string;
  side: "YES" | "NO";
  rawPrice: number;
  feeBps: number;
  effectivePrice: number;
  stakeUsd: number;
  shares: number;
}

export interface ArbitrageComparisonResult {
  hasArbitrage: boolean;
  bestStrategy: {
    description: string;
    combinedEffectiveImplied: number;
    grossRoiPct: number;
    netRoiPct: number;
    guaranteedPayoutUsd: number;
    guaranteedProfitUsd: number;
    legs: [ArbitrageLeg, ArbitrageLeg];
  };
  allStrategies: Array<{
    description: string;
    combinedEffectiveImplied: number;
    netRoiPct: number;
    hasArbitrage: boolean;
  }>;
  edgeVsCounterparty?: {
    venueAPriceYes: number;
    counterpartyFairYes: number;
    edgeBps: number;
    evPct: number;
  };
}

/**
 * Evaluate two-way cross-venue arbitrage between Venue A (yes/no prices) and Venue B (yes/no prices).
 * Fee bps is applied as an effective cost markup on each leg: effectivePrice = price * (1 + feeBps / 10000).
 */
export function compareBinaryVenues(params: {
  venueAName: string;
  venueAYes: number;
  venueANo: number;
  venueAFeeBps?: number;
  venueBName: string;
  venueBYes: number;
  venueBNo: number;
  venueBFeeBps?: number;
  totalStakeUsd: number;
  counterpartyFairYes?: number;
}): ArbitrageComparisonResult {
  const feeA = params.venueAFeeBps ?? 0;
  const feeB = params.venueBFeeBps ?? 0;

  const evalPair = (
    desc: string,
    leg1: { venue: string; side: "YES" | "NO"; price: number; feeBps: number },
    leg2: { venue: string; side: "YES" | "NO"; price: number; feeBps: number }
  ) => {
    const eff1 = leg1.price * (1 + leg1.feeBps / 10_000);
    const eff2 = leg2.price * (1 + leg2.feeBps / 10_000);
    const combined = eff1 + eff2;
    const rawCombined = leg1.price + leg2.price;
    const guaranteedPayout = params.totalStakeUsd / combined;
    const stake1 = guaranteedPayout * eff1;
    const stake2 = guaranteedPayout * eff2;
    const netRoiPct = ((1 / combined) - 1) * 100;
    const grossRoiPct = ((1 / rawCombined) - 1) * 100;

    return {
      description: desc,
      combinedEffectiveImplied: round(combined, 6),
      grossRoiPct: round(grossRoiPct, 3),
      netRoiPct: round(netRoiPct, 3),
      guaranteedPayoutUsd: round(guaranteedPayout, 2),
      guaranteedProfitUsd: round(guaranteedPayout - params.totalStakeUsd, 2),
      hasArbitrage: combined < 1,
      legs: [
        {
          venue: leg1.venue,
          side: leg1.side,
          rawPrice: round(leg1.price, 6),
          feeBps: leg1.feeBps,
          effectivePrice: round(eff1, 6),
          stakeUsd: round(stake1, 2),
          shares: round(guaranteedPayout, 4),
        },
        {
          venue: leg2.venue,
          side: leg2.side,
          rawPrice: round(leg2.price, 6),
          feeBps: leg2.feeBps,
          effectivePrice: round(eff2, 6),
          stakeUsd: round(stake2, 2),
          shares: round(guaranteedPayout, 4),
        },
      ] as [ArbitrageLeg, ArbitrageLeg],
    };
  };

  const strat1 = evalPair(
    `Buy YES on ${params.venueAName} + Buy NO on ${params.venueBName}`,
    { venue: params.venueAName, side: "YES", price: params.venueAYes, feeBps: feeA },
    { venue: params.venueBName, side: "NO", price: params.venueBNo, feeBps: feeB }
  );

  const strat2 = evalPair(
    `Buy NO on ${params.venueAName} + Buy YES on ${params.venueBName}`,
    { venue: params.venueAName, side: "NO", price: params.venueANo, feeBps: feeA },
    { venue: params.venueBName, side: "YES", price: params.venueBYes, feeBps: feeB }
  );

  const best = strat1.combinedEffectiveImplied <= strat2.combinedEffectiveImplied ? strat1 : strat2;

  const edgeVsCounterparty =
    params.counterpartyFairYes !== undefined
      ? {
          venueAPriceYes: round(params.venueAYes, 6),
          counterpartyFairYes: round(params.counterpartyFairYes, 6),
          edgeBps: Math.round((params.counterpartyFairYes - params.venueAYes) * 10_000),
          evPct: round(((params.counterpartyFairYes / params.venueAYes) - 1) * 100, 3),
        }
      : undefined;

  return {
    hasArbitrage: best.hasArbitrage,
    bestStrategy: {
      description: best.description,
      combinedEffectiveImplied: best.combinedEffectiveImplied,
      grossRoiPct: best.grossRoiPct,
      netRoiPct: best.netRoiPct,
      guaranteedPayoutUsd: best.guaranteedPayoutUsd,
      guaranteedProfitUsd: best.guaranteedProfitUsd,
      legs: best.legs,
    },
    allStrategies: [strat1, strat2].map((s) => ({
      description: s.description,
      combinedEffectiveImplied: s.combinedEffectiveImplied,
      netRoiPct: s.netRoiPct,
      hasArbitrage: s.hasArbitrage,
    })),
    ...(edgeVsCounterparty ? { edgeVsCounterparty } : {}),
  };
}

/** Deterministic Mulberry32 PRNG for reproducible Monte Carlo simulations. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[idx] ?? 0;
}

export interface KellySizingResult {
  bankrollUsd: number;
  fairProbability: number;
  marketPrice: number;
  netOddsB: number;
  edgeBps: number;
  evPct: number;
  fullKellyFraction: number;
  kellyMultiplier: number;
  appliedFraction: number;
  recommendedStakeUsd: number;
  recommendedStakePct: number;
  expectedLogGrowthPerBet: number;
  monteCarlo: {
    paths: number;
    betsPerPath: number;
    seed: number;
    p10FinalBankrollUsd: number;
    p50FinalBankrollUsd: number;
    p90FinalBankrollUsd: number;
    probabilityOfProfitPct: number;
    p95MaxDrawdownPct: number;
  };
}

export function sizeKellyWithMonteCarlo(params: {
  bankrollUsd: number;
  fairProbability: number;
  marketPrice: number;
  kellyMultiplier: number;
  betsPerPath?: number;
  paths?: number;
  seed?: number;
}): KellySizingResult {
  const { bankrollUsd, fairProbability: p, marketPrice, kellyMultiplier } = params;
  if (bankrollUsd <= 0) throw new Error("bankrollUsd must be > 0");
  if (p <= 0 || p >= 1) throw new Error("fairProbability must be strictly between 0 and 1");
  if (marketPrice <= 0 || marketPrice >= 1) throw new Error("marketPrice must be strictly between 0 and 1");
  if (kellyMultiplier <= 0 || kellyMultiplier > 2) throw new Error("kellyMultiplier must be in (0, 2]");

  const b = (1 - marketPrice) / marketPrice; // net profit per $1 risked
  const q = 1 - p;
  const rawFullKelly = (b * p - q) / b;
  const fullKellyFraction = Math.max(0, rawFullKelly);
  const appliedFraction = Math.min(0.95, fullKellyFraction * kellyMultiplier);
  const recommendedStakeUsd = bankrollUsd * appliedFraction;

  const expectedLogGrowthPerBet =
    appliedFraction > 0
      ? p * Math.log(1 + appliedFraction * b) + q * Math.log(1 - appliedFraction)
      : 0;

  const betsPerPath = params.betsPerPath ?? 100;
  const paths = params.paths ?? 500;
  const seed = params.seed ?? 42;
  const rand = mulberry32(seed);

  const finals: number[] = [];
  const maxDrawdowns: number[] = [];
  let profitablePaths = 0;

  for (let pathIdx = 0; pathIdx < paths; pathIdx += 1) {
    let equity = bankrollUsd;
    let peak = bankrollUsd;
    let maxDd = 0;

    for (let step = 0; step < betsPerPath; step += 1) {
      if (appliedFraction <= 0 || equity <= 1e-6) break;
      const stake = equity * appliedFraction;
      if (rand() < p) {
        equity += stake * b;
      } else {
        equity -= stake;
      }
      if (equity > peak) {
        peak = equity;
      } else {
        const dd = (peak - equity) / peak;
        if (dd > maxDd) maxDd = dd;
      }
    }

    finals.push(equity);
    maxDrawdowns.push(maxDd);
    if (equity > bankrollUsd) profitablePaths += 1;
  }

  finals.sort((a, bVal) => a - bVal);
  maxDrawdowns.sort((a, bVal) => a - bVal);

  return {
    bankrollUsd: round(bankrollUsd, 2),
    fairProbability: round(p, 6),
    marketPrice: round(marketPrice, 6),
    netOddsB: round(b, 4),
    edgeBps: Math.round((p - marketPrice) * 10_000),
    evPct: round(((p / marketPrice) - 1) * 100, 3),
    fullKellyFraction: round(fullKellyFraction, 6),
    kellyMultiplier: round(kellyMultiplier, 4),
    appliedFraction: round(appliedFraction, 6),
    recommendedStakeUsd: round(recommendedStakeUsd, 2),
    recommendedStakePct: round(appliedFraction * 100, 3),
    expectedLogGrowthPerBet: round(expectedLogGrowthPerBet, 6),
    monteCarlo: {
      paths,
      betsPerPath,
      seed,
      p10FinalBankrollUsd: round(percentile(finals, 0.1), 2),
      p50FinalBankrollUsd: round(percentile(finals, 0.5), 2),
      p90FinalBankrollUsd: round(percentile(finals, 0.9), 2),
      probabilityOfProfitPct: round((profitablePaths / paths) * 100, 2),
      p95MaxDrawdownPct: round(percentile(maxDrawdowns, 0.95) * 100, 2),
    },
  };
}
