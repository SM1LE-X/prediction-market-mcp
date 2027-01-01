import { TtlLruCache } from "../lib/cache.js";
import { ResilientHttpClient } from "../lib/http.js";
import { probabilityToAmericanOdds, probabilityToDecimalOdds, round } from "../lib/quant.js";
import type {
  CacheStats,
  MarketStatus,
  NormalizedMarket,
  NormalizedOrderbook,
  OrderbookLevel,
  VenueHealth,
} from "../types.js";

const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";

export interface RawKalshiMarket {
  ticker: string;
  event_ticker?: string;
  title?: string;
  subtitle?: string;
  yes_sub_title?: string;
  no_sub_title?: string;
  category?: string;
  status?: string;
  yes_bid?: number;
  yes_ask?: number;
  no_bid?: number;
  no_ask?: number;
  last_price?: number;
  yes_bid_dollars?: string | number;
  yes_ask_dollars?: string | number;
  no_bid_dollars?: string | number;
  no_ask_dollars?: string | number;
  last_price_dollars?: string | number;
  volume_24h?: number;
  volume_24h_fp?: string | number;
  volume?: number;
  volume_fp?: string | number;
  liquidity?: number;
  liquidity_dollars?: string | number;
  open_interest?: number;
  open_interest_fp?: string | number;
  close_time?: string;
  rules_primary?: string;
  rules_secondary?: string;
  mve_collection_ticker?: string;
}

export interface RawKalshiEvent {
  event_ticker: string;
  title?: string;
  category?: string;
  markets?: RawKalshiMarket[];
}

export interface RawKalshiOrderbookResponse {
  orderbook_fp?: {
    yes_dollars?: Array<[string | number, string | number]>;
    no_dollars?: Array<[string | number, string | number]>;
  };
  orderbook?: {
    yes?: Array<[number, number]>;
    no?: Array<[number, number]>;
  };
}

function toNum(val: string | number | undefined | null): number {
  if (val === undefined || val === null || val === "") return 0;
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : 0;
}

function parseDollarPrice(dollars: string | number | undefined, cents: number | undefined): number | null {
  if (dollars !== undefined && dollars !== null && dollars !== "") {
    const n = Number(dollars);
    if (Number.isFinite(n) && n >= 0 && n <= 1) return n;
  }
  if (cents !== undefined && Number.isFinite(cents) && cents >= 0 && cents <= 100) {
    return cents / 100;
  }
  return null;
}

export function normalizeKalshiMarket(
  raw: RawKalshiMarket,
  eventCategory?: string,
  eventTitle?: string
): NormalizedMarket {
  const yesBid = parseDollarPrice(raw.yes_bid_dollars, raw.yes_bid);
  const yesAsk = parseDollarPrice(raw.yes_ask_dollars, raw.yes_ask);
  const noBid = parseDollarPrice(raw.no_bid_dollars, raw.no_bid);
  const noAsk = parseDollarPrice(raw.no_ask_dollars, raw.no_ask);
  const lastPrice = parseDollarPrice(raw.last_price_dollars, raw.last_price);

  let yesPrice = 0.5;
  if (yesBid !== null && yesAsk !== null && yesBid > 0 && yesAsk < 1) {
    yesPrice = (yesBid + yesAsk) / 2;
  } else if (lastPrice !== null && lastPrice > 0) {
    yesPrice = lastPrice;
  } else if (yesAsk !== null && yesAsk > 0 && yesAsk < 1) {
    yesPrice = yesAsk;
  } else if (yesBid !== null && yesBid > 0) {
    yesPrice = yesBid;
  }
  const noPrice = round(Math.max(0, Math.min(1, 1 - yesPrice)), 6);

  const spreadBps =
    yesBid !== null && yesAsk !== null && yesAsk >= yesBid
      ? Math.round((yesAsk - yesBid) * 10_000)
      : null;

  let status: MarketStatus = "open";
  const st = (raw.status ?? "").toLowerCase();
  if (st === "closed" || st === "finalized" || st === "settled") status = "closed";
  else if (st === "determined") status = "resolved";
  else if (st === "paused" || st === "inactive") status = "suspended";

  const volume24h = toNum(raw.volume_24h_fp ?? raw.volume_24h);
  const volumeTotal = toNum(raw.volume_fp ?? raw.volume);
  const openInterest = toNum(raw.open_interest_fp ?? raw.open_interest);
  const liquidity =
    raw.liquidity_dollars !== undefined
      ? toNum(raw.liquidity_dollars)
      : raw.liquidity !== undefined
        ? raw.liquidity / 100
        : openInterest;

  const question =
    raw.title?.trim() ||
    (eventTitle && raw.yes_sub_title ? `${eventTitle} — ${raw.yes_sub_title}` : eventTitle) ||
    raw.ticker;

  const rules = [raw.rules_primary?.trim(), raw.rules_secondary?.trim()].filter(Boolean).join("\n\n") || null;
  const eventTicker = raw.event_ticker ?? raw.ticker;

  return {
    venue: "kalshi",
    id: raw.ticker,
    slug: eventTicker,
    question,
    category: raw.category?.trim() || eventCategory?.trim() || "General",
    status,
    outcomes: [
      {
        name: raw.yes_sub_title ? `Yes (${raw.yes_sub_title})` : "Yes",
        price: round(yesPrice, 6),
        cents: round(yesPrice * 100, 2),
        americanOdds: probabilityToAmericanOdds(yesPrice),
        decimalOdds: probabilityToDecimalOdds(yesPrice),
        tokenId: `${raw.ticker}:yes`,
      },
      {
        name: raw.no_sub_title ? `No (${raw.no_sub_title})` : "No",
        price: round(noPrice, 6),
        cents: round(noPrice * 100, 2),
        americanOdds: probabilityToAmericanOdds(noPrice),
        decimalOdds: probabilityToDecimalOdds(noPrice),
        tokenId: `${raw.ticker}:no`,
      },
    ],
    spreadBps,
    volume24h: round(volume24h, 2),
    volumeTotal: round(volumeTotal, 2),
    liquidity: round(liquidity, 2),
    closeTime: raw.close_time ?? null,
    resolutionSource: "Kalshi Exchange Rules",
    resolutionRules: rules,
    url: `https://kalshi.com/markets/${eventTicker.toLowerCase()}`,
    venueMeta: {
      eventTicker,
      yesBid,
      yesAsk: yesAsk ?? (noBid !== null ? round(1 - noBid, 6) : null),
    },
  };
}

function buildOrderbookSide(levels: Array<{ price: number; size: number }>, sortDir: "asc" | "desc"): OrderbookLevel[] {
  const sorted = levels
    .filter((l) => l.price > 0 && l.price < 1 && l.size > 0)
    .sort((a, b) => (sortDir === "asc" ? a.price - b.price : b.price - a.price));

  let cumulative = 0;
  return sorted.map((l) => {
    const notionalUsd = l.price * l.size;
    cumulative += notionalUsd;
    return {
      price: round(l.price, 6),
      size: round(l.size, 4),
      notionalUsd: round(notionalUsd, 2),
      cumulativeUsd: round(cumulative, 2),
    };
  });
}

/**
 * In Kalshi's binary CLOB, resting orders are reported as bids on YES and bids on NO.
 * A resting NO bid at price q is economically identical to a YES ask at price (1 - q),
 * and a resting YES bid at price p is economically identical to a NO ask at price (1 - p).
 */
export function normalizeKalshiOrderbook(
  raw: RawKalshiOrderbookResponse,
  ticker: string,
  outcome: "yes" | "no" = "yes"
): NormalizedOrderbook {
  const yesBidsRaw: Array<{ price: number; size: number }> = [];
  const noBidsRaw: Array<{ price: number; size: number }> = [];

  if (raw.orderbook_fp) {
    for (const [p, s] of raw.orderbook_fp.yes_dollars ?? []) {
      yesBidsRaw.push({ price: toNum(p), size: toNum(s) });
    }
    for (const [p, s] of raw.orderbook_fp.no_dollars ?? []) {
      noBidsRaw.push({ price: toNum(p), size: toNum(s) });
    }
  } else if (raw.orderbook) {
    for (const [cents, s] of raw.orderbook.yes ?? []) {
      yesBidsRaw.push({ price: cents / 100, size: s });
    }
    for (const [cents, s] of raw.orderbook.no ?? []) {
      noBidsRaw.push({ price: cents / 100, size: s });
    }
  }

  const bids =
    outcome === "yes"
      ? buildOrderbookSide(yesBidsRaw, "desc")
      : buildOrderbookSide(noBidsRaw, "desc");

  const asks =
    outcome === "yes"
      ? buildOrderbookSide(
          noBidsRaw.map((l) => ({ price: round(1 - l.price, 6), size: l.size })),
          "asc"
        )
      : buildOrderbookSide(
          yesBidsRaw.map((l) => ({ price: round(1 - l.price, 6), size: l.size })),
          "asc"
        );

  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const midpoint =
    bestBid !== null && bestAsk !== null
      ? round((bestBid + bestAsk) / 2, 6)
      : bestBid ?? bestAsk;
  const spreadBps =
    bestBid !== null && bestAsk !== null && bestAsk >= bestBid
      ? Math.round((bestAsk - bestBid) * 10_000)
      : null;

  return {
    venue: "kalshi",
    marketId: ticker,
    outcome,
    tokenId: `${ticker}:${outcome}`,
    timestamp: new Date().toISOString(),
    bids,
    asks,
    bestBid,
    bestAsk,
    midpoint,
    spreadBps,
    totalBidDepthUsd: bids.length > 0 ? (bids[bids.length - 1]?.cumulativeUsd ?? 0) : 0,
    totalAskDepthUsd: asks.length > 0 ? (asks[asks.length - 1]?.cumulativeUsd ?? 0) : 0,
  };
}

export class KalshiAdapter {
  private readonly marketCache = new TtlLruCache<NormalizedMarket[]>("kalshi:markets", 15_000, 64);
  private readonly detailCache = new TtlLruCache<NormalizedMarket>("kalshi:detail", 15_000, 256);
  private readonly bookCache = new TtlLruCache<NormalizedOrderbook>("kalshi:orderbook", 3_000, 256);

  constructor(private readonly http: ResilientHttpClient = new ResilientHttpClient()) {}

  async listActiveMarkets(limit = 100): Promise<NormalizedMarket[]> {
    const capped = Math.min(Math.max(limit, 1), 200);
    return this.marketCache.getOrSet(`active:${capped}`, async () => {
      // Query open events with nested markets to get rich real single-event markets (not MVE parlay spam)
      const url = `${KALSHI_BASE}/events?status=open&with_nested_markets=true&limit=60`;
      const resp = await this.http.getJson<{ events?: RawKalshiEvent[] }>(url);
      const markets: NormalizedMarket[] = [];
      for (const ev of resp.events ?? []) {
        for (const m of ev.markets ?? []) {
          if (m.mve_collection_ticker) continue;
          markets.push(normalizeKalshiMarket(m, ev.category, ev.title));
        }
      }
      markets.sort((a, b) => b.volume24h - a.volume24h || b.liquidity - a.liquidity);
      return markets.slice(0, capped);
    });
  }

  async getMarket(ticker: string): Promise<NormalizedMarket> {
    const cleanTicker = ticker.trim().toUpperCase();
    return this.detailCache.getOrSet(`market:${cleanTicker}`, async () => {
      const resp = await this.http.getJson<{ market?: RawKalshiMarket }>(
        `${KALSHI_BASE}/markets/${encodeURIComponent(cleanTicker)}`
      );
      if (!resp.market) {
        throw new Error(`Kalshi market not found for ticker "${cleanTicker}"`);
      }
      return normalizeKalshiMarket(resp.market);
    });
  }

  async getOrderbook(ticker: string, outcome: "yes" | "no" = "yes"): Promise<NormalizedOrderbook> {
    const cleanTicker = ticker.trim().replace(/:(yes|no)$/i, "").toUpperCase();
    return this.bookCache.getOrSet(`book:${cleanTicker}:${outcome}`, async () => {
      const raw = await this.http.getJson<RawKalshiOrderbookResponse>(
        `${KALSHI_BASE}/markets/${encodeURIComponent(cleanTicker)}/orderbook`
      );
      return normalizeKalshiOrderbook(raw, cleanTicker, outcome);
    });
  }

  async health(): Promise<VenueHealth> {
    const endpoint = `${KALSHI_BASE}/events?status=open&limit=1`;
    const started = performance.now();
    try {
      await this.http.getJson<unknown>(endpoint);
      return {
        venue: "kalshi",
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        endpoint,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        venue: "kalshi",
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        endpoint,
        error: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString(),
      };
    }
  }

  cacheStats(): CacheStats[] {
    return [this.marketCache.stats(), this.detailCache.stats(), this.bookCache.stats()];
  }
}
