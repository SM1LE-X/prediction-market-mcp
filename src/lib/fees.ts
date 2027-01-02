import type { MarketCurrency, OrderbookLevel, VenueId, VenueRole } from "../types.js";
import { round, simulateOrderbookSweep } from "./quant.js";

export type FeeRole = "taker" | "maker";

export interface FeeQuoteInput {
  venue: VenueId;
  price: number;
  /** Number of shares/contracts (provide shares OR usdNotional) */
  shares?: number;
  /** Dollar notional budget (converted to shares = usdNotional / price) */
  usdNotional?: number;
  category?: string;
  role?: FeeRole;
  rateOverride?: number;
}

export interface FeeQuoteResult {
  venue: VenueId;
  currency: MarketCurrency;
  venueRole: VenueRole;
  feeRole: FeeRole;
  category: string;
  price: number;
  shares: number;
  grossNotionalUsd: number;
  rateApplied: number;
  formula: string;
  feeUsd: number;
  feeBps: number;
  effectivePrice: number;
  totalCostUsd: number;
  warning?: string;
}

function ceilCent(amountUsd: number): number {
  if (amountUsd <= 0) return 0;
  return Math.ceil(amountUsd * 100 - 1e-9) / 100;
}

/**
 * Resolve Polymarket Nov 20, 2026 fee schedule rate by category:
 * - Crypto / short-term (5m/15m/hourly/BTC/ETH/SOL): 0.05
 * - Sports / Finance / Macro / Tech fee-enabled markets: 0.01
 * - Politics / General fee-free markets: 0.00
 */
export function resolvePolymarketFeeRate(category?: string): number {
  const c = (category ?? "").toLowerCase();
  if (/crypto|bitcoin|ethereum|solana|btc|eth|sol|minutely|5m|15m|short/.test(c)) return 0.05;
  if (/politic|election|geopolit/.test(c)) return 0.0;
  if (/sport|nba|nfl|mlb|nhl|soccer|ufc|finance|macro|fed|stock|tech/.test(c)) return 0.01;
  return 0.0;
}

/**
 * Exact venue fee curve calculation:
 * - Kalshi: ceil_cent(0.07 * contracts * P * (1 - P)) taker; 0.0175 maker
 * - Polymarket: shares * rate * P * (1 - P) (Nov 20, 2026 parabolic curve)
 * - Limitless: shares * 0.03 * P * (1 - P) taker (Base CLOB parabolic curve), 0 maker
 * - Manifold: 0 USD (MANA_PLAY_MONEY — non-cash sentiment venue)
 */
export function quoteVenueFee(input: FeeQuoteInput): FeeQuoteResult {
  const { venue, price } = input;
  const feeRole: FeeRole = input.role ?? "taker";
  const category = input.category?.trim() || "General";

  if (!Number.isFinite(price) || price <= 0 || price >= 1) {
    throw new Error(`price must be strictly between 0 and 1, got ${price}`);
  }

  const shares =
    input.shares !== undefined
      ? input.shares
      : input.usdNotional !== undefined
        ? input.usdNotional / price
        : (() => {
            throw new Error("Provide either shares or usdNotional");
          })();

  if (!Number.isFinite(shares) || shares <= 0) {
    throw new Error(`shares must be > 0, got ${shares}`);
  }

  const grossNotionalUsd = shares * price;
  const varianceTerm = price * (1 - price);

  let currency: MarketCurrency = "USD";
  let venueRole: VenueRole = "real_money";
  let rateApplied = 0;
  let formula = "";
  let feeUsd = 0;
  let warning: string | undefined;

  switch (venue) {
    case "kalshi": {
      currency = "USD";
      rateApplied = input.rateOverride ?? (feeRole === "maker" ? 0.0175 : 0.07);
      const rawFee = rateApplied * shares * varianceTerm;
      feeUsd = ceilCent(rawFee);
      formula = `ceil_cent(${rateApplied} * contracts * P * (1 - P))`;
      break;
    }
    case "polymarket": {
      currency = "USDC";
      rateApplied = input.rateOverride ?? (feeRole === "maker" ? 0 : resolvePolymarketFeeRate(category));
      feeUsd = round(shares * rateApplied * varianceTerm, 4);
      formula = `shares * ${rateApplied} * P * (1 - P)`;
      break;
    }
    case "limitless": {
      currency = "USDC";
      rateApplied = input.rateOverride ?? (feeRole === "maker" ? 0 : 0.03);
      feeUsd = round(shares * rateApplied * varianceTerm, 4);
      formula = `shares * ${rateApplied} * P * (1 - P)`;
      break;
    }
    case "manifold": {
      currency = "MANA_PLAY_MONEY";
      venueRole = "sentiment_signal";
      rateApplied = 0;
      feeUsd = 0;
      formula = "0 (play-money Mana — not real USD)";
      warning = "Manifold uses play-money Mana (MANA_PLAY_MONEY). Do not treat as real-money arbitrage.";
      break;
    }
  }

  const totalCostUsd = grossNotionalUsd + feeUsd;
  const effectivePrice = totalCostUsd / shares;
  const feeBps = Math.round((effectivePrice - price) * 10_000);

  return {
    venue,
    currency,
    venueRole,
    feeRole,
    category,
    price: round(price, 6),
    shares: round(shares, 4),
    grossNotionalUsd: round(grossNotionalUsd, 2),
    rateApplied: round(rateApplied, 5),
    formula,
    feeUsd: round(feeUsd, 4),
    feeBps,
    effectivePrice: round(effectivePrice, 6),
    totalCostUsd: round(totalCostUsd, 2),
    ...(warning ? { warning } : {}),
  };
}

export interface ExecutableEdgeResult {
  venue: VenueId;
  currency: MarketCurrency;
  venueRole: VenueRole;
  marketId: string;
  side: "buy_yes" | "buy_no";
  fairProbability: number;
  requestedUsd: number;
  executable: boolean;
  verdict: string;
  bestAsk: number | null;
  vwapFill: number | null;
  effectiveAllInPrice: number | null;
  quotedEdgeBps: number | null;
  slippageBps: number | null;
  feeBps: number;
  feeUsd: number;
  netEdgeAfterFeesAndSlippageBps: number | null;
  netEvPct: number | null;
  sharesFilled: number;
  unfilledUsd: number;
  maxExecutableUsd: number;
  recommendedKellyStakeUsd: number;
}

/**
 * Walk a live L2 ask orderbook, apply the exact venue fee curve, and compute
 * whether the trade has positive net edge after both slippage AND fees — plus
 * the exact maximum USD size where marginal net edge remains > 0.
 */
export function computeExecutableEdge(params: {
  venue: VenueId;
  marketId: string;
  category?: string;
  side: "buy_yes" | "buy_no";
  asks: OrderbookLevel[];
  fairProbability: number;
  usdSize: number;
  bankrollUsd?: number;
  kellyMultiplier?: number;
  feeRateOverride?: number;
}): ExecutableEdgeResult {
  const { venue, marketId, side, asks, fairProbability, usdSize } = params;
  const currency: MarketCurrency =
    venue === "kalshi" ? "USD" : venue === "manifold" ? "MANA_PLAY_MONEY" : "USDC";
  const venueRole: VenueRole = venue === "manifold" ? "sentiment_signal" : "real_money";

  const sweep = simulateOrderbookSweep(asks, usdSize);
  if (sweep.vwapPrice === null || sweep.bestPrice === null || sweep.sharesFilled <= 0) {
    return {
      venue,
      currency,
      venueRole,
      marketId,
      side,
      fairProbability: round(fairProbability, 6),
      requestedUsd: round(usdSize, 2),
      executable: false,
      verdict: "NOT_EXECUTABLE: no ask liquidity available on this side.",
      bestAsk: null,
      vwapFill: null,
      effectiveAllInPrice: null,
      quotedEdgeBps: null,
      slippageBps: null,
      feeBps: 0,
      feeUsd: 0,
      netEdgeAfterFeesAndSlippageBps: null,
      netEvPct: null,
      sharesFilled: 0,
      unfilledUsd: round(usdSize, 2),
      maxExecutableUsd: 0,
      recommendedKellyStakeUsd: 0,
    };
  }

  const fee = quoteVenueFee({
    venue,
    price: sweep.vwapPrice,
    shares: sweep.sharesFilled,
    category: params.category,
    role: "taker",
    rateOverride: params.feeRateOverride,
  });

  const quotedEdgeBps = Math.round((fairProbability - sweep.bestPrice) * 10_000);
  const slippageBps = sweep.priceImpactBps ?? 0;
  const effectiveAllInPrice = fee.effectivePrice;
  const netEdgeBps = Math.round((fairProbability - effectiveAllInPrice) * 10_000);
  const netEvPct = round(((fairProbability / effectiveAllInPrice) - 1) * 100, 3);

  // Compute maxExecutableUsd: walk sorted ask levels while marginal all-in price < fairProbability
  const sortedAsks = [...asks].filter((l) => l.price > 0 && l.size > 0).sort((a, b) => a.price - b.price);
  let maxExecutableUsd = 0;
  for (const lvl of sortedAsks) {
    const lvlFee = quoteVenueFee({
      venue,
      price: lvl.price,
      shares: Math.max(1, lvl.size),
      category: params.category,
      role: "taker",
      rateOverride: params.feeRateOverride,
    });
    if (lvlFee.effectivePrice < fairProbability) {
      maxExecutableUsd += lvl.price * lvl.size;
    } else {
      break;
    }
  }

  const executable =
    venueRole === "real_money" &&
    effectiveAllInPrice < 1 &&
    netEdgeBps > 0 &&
    sweep.filledUsd > 0;

  // Quarter-Kelly default sizing on the net all-in price, capped by maxExecutableUsd (0 for non-executable / play-money)
  const bankroll = params.bankrollUsd ?? 10_000;
  const mult = params.kellyMultiplier ?? 0.25;
  let recommendedKellyStakeUsd = 0;
  if (executable && effectiveAllInPrice > 0 && effectiveAllInPrice < 1) {
    const b = (1 - effectiveAllInPrice) / effectiveAllInPrice;
    const rawFullKelly = Math.max(0, (b * fairProbability - (1 - fairProbability)) / b);
    const rawKellyUsd = bankroll * Math.min(0.95, rawFullKelly * mult);
    recommendedKellyStakeUsd = round(Math.min(rawKellyUsd, maxExecutableUsd), 2);
  }
  const verdict =
    venueRole === "sentiment_signal"
      ? "SENTIMENT_ONLY: Manifold uses play-money Mana; do not execute as real-money arb."
      : netEdgeBps > 0
        ? `EXECUTABLE: +${netEdgeBps} bps net edge after ${slippageBps} bps slippage and ${fee.feeBps} bps fees (max $${round(maxExecutableUsd, 2)} depth).`
        : `NOT_EXECUTABLE: quoted edge (${quotedEdgeBps} bps) turns negative (${netEdgeBps} bps) after ${slippageBps} bps slippage and ${fee.feeBps} bps fees.`;

  return {
    venue,
    currency,
    venueRole,
    marketId,
    side,
    fairProbability: round(fairProbability, 6),
    requestedUsd: round(usdSize, 2),
    executable,
    verdict,
    bestAsk: sweep.bestPrice,
    vwapFill: sweep.vwapPrice,
    effectiveAllInPrice,
    quotedEdgeBps,
    slippageBps,
    feeBps: fee.feeBps,
    feeUsd: fee.feeUsd,
    netEdgeAfterFeesAndSlippageBps: netEdgeBps,
    netEvPct,
    sharesFilled: sweep.sharesFilled,
    unfilledUsd: sweep.unfilledUsd,
    maxExecutableUsd: round(maxExecutableUsd, 2),
    recommendedKellyStakeUsd,
  };
}
