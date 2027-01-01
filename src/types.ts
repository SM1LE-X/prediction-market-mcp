export type VenueId = "polymarket" | "kalshi" | "manifold";

export type MarketStatus = "open" | "closed" | "resolved" | "suspended";

export interface NormalizedOutcome {
  name: string;
  /** Implied probability in [0, 1] */
  price: number;
  /** Price in cents [0, 100] */
  cents: number;
  /** American odds (e.g. -150, +220), null if probability is 0 or 1 */
  americanOdds: number | null;
  /** Decimal odds (e.g. 1.667, 3.20), null if probability <= 0 */
  decimalOdds: number | null;
  /** Venue-specific tradable token / contract ID */
  tokenId?: string;
}

export interface NormalizedMarket {
  venue: VenueId;
  /** Polymarket numeric id, Kalshi market ticker, or Manifold contract id */
  id: string;
  /** Polymarket slug, Kalshi event_ticker, or Manifold slug */
  slug: string;
  question: string;
  category: string;
  status: MarketStatus;
  outcomes: NormalizedOutcome[];
  /** Best bid-ask spread for primary (Yes) outcome in basis points, null if unavailable */
  spreadBps: number | null;
  /** 24-hour traded volume in USD (or play-money M$ on Manifold) */
  volume24h: number;
  /** Total cumulative volume */
  volumeTotal: number;
  /** Available liquidity / open interest */
  liquidity: number;
  /** ISO-8601 close / expiration timestamp */
  closeTime: string | null;
  resolutionSource: string | null;
  /** Full resolution rules (omitted in lean search lists; present in get_market) */
  resolutionRules?: string | null;
  url: string;
  venueMeta?: {
    conditionId?: string;
    eventTicker?: string;
    seriesTicker?: string;
    clobTokenIds?: string[];
    yesBid?: number | null;
    yesAsk?: number | null;
    ammPool?: { yes: number; no: number };
  };
}

export interface OrderbookLevel {
  /** Price per $1 payout share in [0, 1] */
  price: number;
  /** Number of shares / contracts available at this level */
  size: number;
  /** Dollar notional at this level (price * size) */
  notionalUsd: number;
  /** Cumulative dollar notional up to and including this level */
  cumulativeUsd: number;
}

export interface OrderbookMicrostructure {
  /** Top-of-book & visible depth imbalance in [-1, 1]: (bidDepth - askDepth) / (bidDepth + askDepth) */
  imbalanceRatio: number | null;
  /** Size-weighted mid price using top bid/ask sizes */
  microprice: number | null;
  /** Effective round-trip spread in bps for a $1,000 market order (VWAP buy - VWAP sell) */
  effectiveSpread1kBps: number | null;
  /** Book type: true CLOB vs synthetic CPMM curve */
  bookType: "clob" | "cpmm_synthetic";
}

export interface NormalizedOrderbook {
  venue: VenueId;
  marketId: string;
  outcome: "yes" | "no";
  tokenId?: string;
  timestamp: string;
  /** Sorted descending by price (highest bid first) */
  bids: OrderbookLevel[];
  /** Sorted ascending by price (lowest ask first) */
  asks: OrderbookLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  midpoint: number | null;
  spreadBps: number | null;
  totalBidDepthUsd: number;
  totalAskDepthUsd: number;
  microstructure: OrderbookMicrostructure;
}

export interface PriceHistoryPoint {
  timestamp: string;
  price: number;
}

export interface PriceHistorySummary {
  venue: VenueId;
  marketId: string;
  tokenId?: string;
  interval: string;
  pointCount: number;
  latestPrice: number | null;
  high: number | null;
  low: number | null;
  delta1hBps: number | null;
  delta24hBps: number | null;
  /** Period-to-period realized volatility (std dev of price changes in bps) */
  realizedVolBps: number | null;
  steamFlag: "bullish_steam" | "bearish_steam" | "stable";
  points: PriceHistoryPoint[];
}

export interface VenueHealth {
  venue: VenueId;
  ok: boolean;
  latencyMs: number;
  endpoint: string;
  error?: string;
  checkedAt: string;
}

export interface CacheStats {
  name: string;
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
  hitRate: number;
}
