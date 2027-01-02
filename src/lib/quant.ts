import type { OrderbookLevel, OrderbookMicrostructure, PriceHistoryPoint } from "../types.js";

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

  let lo = sum > 1 ? 1 : 1e-4;
  let hi = sum > 1 ? 20 : 1;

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

  if (params.format === "implied") {
    const hasUnitScale = params.odds.some((o) => o > 0 && o <= 1);
    const hasPctScale = params.odds.some((o) => o > 1);
    if (hasUnitScale && hasPctScale) {
      throw new Error(
        `Mixed probability (0-1) and percentage (1-100) scales in implied odds [${params.odds.join(", ")}]. Use one consistent scale.`
      );
    }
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
    const label =
      params.labels?.[idx] ??
      (params.odds.length === 2 ? (idx === 0 ? "Yes / Side A" : "No / Side B") : `Outcome ${idx + 1}`);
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

/**
 * Compute orderbook microstructure metrics:
 * - imbalanceRatio: (bidDepth - askDepth) / (bidDepth + askDepth) in [-1, 1]
 * - microprice: top-of-book size-weighted mid price
 * - effectiveSpread1kBps: VWAP($1k buy) - VWAP($1k sell) in bps
 */
export function computeOrderbookMicrostructure(
  bids: OrderbookLevel[],
  asks: OrderbookLevel[],
  bookType: "clob" | "cpmm_synthetic" = "clob"
): OrderbookMicrostructure {
  const totalBidUsd = bids.length > 0 ? (bids[bids.length - 1]?.cumulativeUsd ?? 0) : 0;
  const totalAskUsd = asks.length > 0 ? (asks[asks.length - 1]?.cumulativeUsd ?? 0) : 0;
  const sumDepth = totalBidUsd + totalAskUsd;
  const imbalanceRatio = sumDepth > 0 ? round((totalBidUsd - totalAskUsd) / sumDepth, 4) : null;

  const topBid = bids[0];
  const topAsk = asks[0];
  let microprice: number | null = null;
  if (topBid && topAsk && topBid.size + topAsk.size > 0) {
    microprice = round(
      (topBid.price * topAsk.size + topAsk.price * topBid.size) / (topBid.size + topAsk.size),
      6
    );
  }

  let effectiveSpread1kBps: number | null = null;
  if (bids.length > 0 && asks.length > 0) {
    const buySim = simulateOrderbookSweep(asks, 1000);
    // Sweep bids descending for a $1k sell
    let rem = 1000;
    let sellProceeds = 0;
    let sellShares = 0;
    for (const lvl of bids) {
      if (rem <= 1e-9) break;
      const cap = lvl.price * lvl.size;
      if (cap <= rem) {
        sellProceeds += cap;
        sellShares += lvl.size;
        rem -= cap;
      } else {
        sellProceeds += rem;
        sellShares += rem / lvl.price;
        rem = 0;
      }
    }
    const sellVwap = sellShares > 0 ? sellProceeds / sellShares : null;
    if (buySim.vwapPrice !== null && sellVwap !== null && buySim.vwapPrice >= sellVwap) {
      effectiveSpread1kBps = Math.round((buySim.vwapPrice - sellVwap) * 10_000);
    }
  }

  return {
    imbalanceRatio,
    microprice,
    effectiveSpread1kBps,
    bookType,
  };
}

/** Analyze price history points into deltas, range, volatility, and steam classification. */
export function summarizePriceHistory(points: PriceHistoryPoint[]): {
  latestPrice: number | null;
  high: number | null;
  low: number | null;
  delta1hBps: number | null;
  delta24hBps: number | null;
  realizedVolBps: number | null;
  steamFlag: "bullish_steam" | "bearish_steam" | "stable";
} {
  if (points.length === 0) {
    return {
      latestPrice: null,
      high: null,
      low: null,
      delta1hBps: null,
      delta24hBps: null,
      realizedVolBps: null,
      steamFlag: "stable",
    };
  }

  const sorted = [...points].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const latest = sorted[sorted.length - 1]!;
  const latestMs = Date.parse(latest.timestamp);

  let high = -Infinity;
  let low = Infinity;
  for (const pt of sorted) {
    if (pt.price > high) high = pt.price;
    if (pt.price < low) low = pt.price;
  }

  const findPointAtOrBefore = (targetMs: number): PriceHistoryPoint | null => {
    let best: PriceHistoryPoint | null = null;
    for (const pt of sorted) {
      if (Date.parse(pt.timestamp) <= targetMs) best = pt;
      else break;
    }
    return best ?? sorted[0] ?? null;
  };

  const p1h = findPointAtOrBefore(latestMs - 3_600_000);
  const p24h = findPointAtOrBefore(latestMs - 86_400_000);
  const delta1hBps = p1h ? Math.round((latest.price - p1h.price) * 10_000) : null;
  const delta24hBps = p24h ? Math.round((latest.price - p24h.price) * 10_000) : null;

  let realizedVolBps: number | null = null;
  if (sorted.length >= 2) {
    const diffs: number[] = [];
    for (let i = 1; i < sorted.length; i += 1) {
      diffs.push((sorted[i]!.price - sorted[i - 1]!.price) * 10_000);
    }
    const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const variance = diffs.reduce((a, b) => a + (b - mean) ** 2, 0) / diffs.length;
    realizedVolBps = round(Math.sqrt(variance), 2);
  }

  let steamFlag: "bullish_steam" | "bearish_steam" | "stable" = "stable";
  if ((delta1hBps !== null && delta1hBps >= 300) || (delta24hBps !== null && delta24hBps >= 500)) {
    steamFlag = "bullish_steam";
  } else if ((delta1hBps !== null && delta1hBps <= -300) || (delta24hBps !== null && delta24hBps <= -500)) {
    steamFlag = "bearish_steam";
  }

  return {
    latestPrice: round(latest.price, 6),
    high: round(high, 6),
    low: round(low, 6),
    delta1hBps,
    delta24hBps,
    realizedVolBps,
    steamFlag,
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

  const b = (1 - marketPrice) / marketPrice;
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

export interface PortfolioBetInput {
  label: string;
  fairProbability: number;
  marketPrice: number;
}

export interface PortfolioKellyAllocation {
  label: string;
  fairProbability: number;
  marketPrice: number;
  edgeBps: number;
  evPct: number;
  standaloneFullKellyPct: number;
  adjustedAllocationPct: number;
  recommendedStakeUsd: number;
}

export interface PortfolioKellyResult {
  mode: "portfolio";
  bankrollUsd: number;
  kellyMultiplier: number;
  pairwiseCorrelation: number;
  maxTotalExposurePct: number;
  totalAllocatedPct: number;
  totalAllocatedUsd: number;
  exposureCapped: boolean;
  allocations: PortfolioKellyAllocation[];
}

/**
 * Correlated multi-bet portfolio Kelly sizing (quadratic mean-variance approximation):
 * Solves f* = Sigma^-1 * mu using Cholesky / Gaussian elimination on the return covariance matrix
 * where Var(r_i) = p_i(1 - p_i) / price_i^2 and Cov(r_i, r_j) = rho * std_i * std_j.
 * Positive-only long constraints + fractional multiplier + hard total-exposure cap.
 */
export function sizePortfolioKelly(params: {
  bankrollUsd: number;
  bets: PortfolioBetInput[];
  kellyMultiplier: number;
  correlation?: number;
  maxTotalExposurePct?: number;
}): PortfolioKellyResult {
  const { bankrollUsd, bets, kellyMultiplier } = params;
  const rho = params.correlation ?? 0;
  const maxExposurePct = params.maxTotalExposurePct ?? 35;

  if (bankrollUsd <= 0) throw new Error("bankrollUsd must be > 0");
  if (bets.length === 0) throw new Error("bets array must contain at least 1 bet");
  if (rho < 0 || rho >= 0.99) throw new Error("correlation must be in [0, 0.99)");
  if (maxExposurePct <= 0 || maxExposurePct > 100) throw new Error("maxTotalExposurePct must be in (0, 100]");

  const n = bets.length;
  const mu: number[] = [];
  const std: number[] = [];
  const standaloneFull: number[] = [];

  for (const bet of bets) {
    if (bet.fairProbability <= 0 || bet.fairProbability >= 1) {
      throw new Error(`Invalid fairProbability for "${bet.label}": ${bet.fairProbability}`);
    }
    if (bet.marketPrice <= 0 || bet.marketPrice >= 1) {
      throw new Error(`Invalid marketPrice for "${bet.label}": ${bet.marketPrice}`);
    }
    const b = (1 - bet.marketPrice) / bet.marketPrice;
    const meanRet = bet.fairProbability * b - (1 - bet.fairProbability);
    const variance = (bet.fairProbability * (1 - bet.fairProbability)) / (bet.marketPrice * bet.marketPrice);
    mu.push(Math.max(0, meanRet));
    std.push(Math.sqrt(variance));
    standaloneFull.push(Math.max(0, meanRet / b));
  }

  // Solve long-only quadratic Kelly (max mu^T f - 0.5 f^T Sigma f, s.t. f >= 0)
  // via order-invariant active-set Gaussian elimination with partial pivoting.
  const solveSubset = (active: number[]): number[] => {
    const m = active.length;
    const A: number[][] = Array.from({ length: m }, (_, i) =>
      Array.from({ length: m }, (_, j) => {
        const ai = active[i]!;
        const aj = active[j]!;
        const si = std[ai]!;
        const sj = std[aj]!;
        return i === j ? si * si : rho * si * sj;
      })
    );
    const rhs = active.map((idx) => mu[idx]!);

    for (let col = 0; col < m; col += 1) {
      let pivotRow = col;
      for (let r = col + 1; r < m; r += 1) {
        if (Math.abs(A[r]![col]!) > Math.abs(A[pivotRow]![col]!)) pivotRow = r;
      }
      if (pivotRow !== col) {
        [A[col], A[pivotRow]] = [A[pivotRow]!, A[col]!];
        [rhs[col], rhs[pivotRow]] = [rhs[pivotRow]!, rhs[col]!];
      }
      const pivot = A[col]![col]!;
      if (Math.abs(pivot) < 1e-12) continue;
      for (let r = col + 1; r < m; r += 1) {
        const factor = A[r]![col]! / pivot;
        for (let c = col; c < m; c += 1) {
          A[r]![c] = A[r]![c]! - factor * A[col]![c]!;
        }
        rhs[r] = rhs[r]! - factor * rhs[col]!;
      }
    }

    const sol = new Array<number>(m).fill(0);
    for (let r = m - 1; r >= 0; r -= 1) {
      const pivot = A[r]![r]!;
      if (Math.abs(pivot) < 1e-12) {
        sol[r] = 0;
        continue;
      }
      let sum = rhs[r]!;
      for (let c = r + 1; c < m; c += 1) {
        sum -= A[r]![c]! * sol[c]!;
      }
      sol[r] = sum / pivot;
    }
    return sol;
  };

  let active = Array.from({ length: n }, (_, i) => i).filter((i) => mu[i]! > 0);
  const rawWeights = new Array<number>(n).fill(0);
  while (active.length > 0) {
    const sol = solveSubset(active);
    let minVal = 0;
    let minPos = -1;
    for (let k = 0; k < sol.length; k += 1) {
      if (sol[k]! < minVal) {
        minVal = sol[k]!;
        minPos = k;
      }
    }
    if (minPos === -1) {
      for (let k = 0; k < active.length; k += 1) {
        rawWeights[active[k]!] = Math.max(0, sol[k]!);
      }
      break;
    }
    active = active.filter((_, k) => k !== minPos);
  }

  // Apply Kelly multiplier & cap by standalone full Kelly * multiplier
  let scaled = rawWeights.map((w, i) => Math.min(w * kellyMultiplier, standaloneFull[i]! * kellyMultiplier));
  const totalFrac = scaled.reduce((a, b) => a + b, 0);
  const capFrac = maxExposurePct / 100;
  let exposureCapped = false;
  if (totalFrac > capFrac && totalFrac > 0) {
    const ratio = capFrac / totalFrac;
    scaled = scaled.map((w) => w * ratio);
    exposureCapped = true;
  }

  const finalTotalFrac = scaled.reduce((a, b) => a + b, 0);

  return {
    mode: "portfolio",
    bankrollUsd: round(bankrollUsd, 2),
    kellyMultiplier: round(kellyMultiplier, 4),
    pairwiseCorrelation: round(rho, 4),
    maxTotalExposurePct: round(maxExposurePct, 2),
    totalAllocatedPct: round(finalTotalFrac * 100, 3),
    totalAllocatedUsd: round(bankrollUsd * finalTotalFrac, 2),
    exposureCapped,
    allocations: bets.map((bet, i) => {
      const allocFrac = scaled[i] ?? 0;
      return {
        label: bet.label,
        fairProbability: round(bet.fairProbability, 6),
        marketPrice: round(bet.marketPrice, 6),
        edgeBps: Math.round((bet.fairProbability - bet.marketPrice) * 10_000),
        evPct: round(((bet.fairProbability / bet.marketPrice) - 1) * 100, 3),
        standaloneFullKellyPct: round((standaloneFull[i] ?? 0) * 100, 3),
        adjustedAllocationPct: round(allocFrac * 100, 3),
        recommendedStakeUsd: round(bankrollUsd * allocFrac, 2),
      };
    }),
  };
}
