export type VenueId = "polymarket" | "kalshi";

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
  /** Venue-specific tradable token / contract ID (Polymarket CLOB token_id or Kalshi ticker+side) */
  tokenId?: string;
}

export interface NormalizedMarket {
  venue: VenueId;
  /** Polymarket numeric id or Kalshi market ticker */
  id: string;
  /** Polymarket slug or Kalshi event_ticker */
  slug: string;
  question: string;
  category: string;
  status: MarketStatus;
  outcomes: NormalizedOutcome[];
  /** Best bid-ask spread for the primary (Yes) outcome in basis points, null if unavailable */
  spreadBps: number | null;
  /** 24-hour traded volume in USD (approx contracts * $1 on Kalshi) */
  volume24h: number;
  /** Total cumulative volume */
  volumeTotal: number;
  /** Available liquidity / open interest in USD */
  liquidity: number;
  /** ISO-8601 close / expiration timestamp */
  closeTime: string | null;
  resolutionSource: string | null;
  resolutionRules: string | null;
  url: string;
  /** Raw venue metadata helpful for follow-up calls */
  venueMeta?: {
    conditionId?: string;
    eventTicker?: string;
    clobTokenIds?: string[];
    yesBid?: number | null;
    yesAsk?: number | null;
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
