import { TtlLruCache } from "../lib/cache.js";
import { ResilientHttpClient } from "../lib/http.js";
import {
  computeOrderbookMicrostructure,
  probabilityToAmericanOdds,
  probabilityToDecimalOdds,
  round,
  summarizePriceHistory,
} from "../lib/quant.js";
import type {
  CacheStats,
  MarketStatus,
  NormalizedMarket,
  NormalizedOrderbook,
  OrderbookLevel,
  PriceHistoryPoint,
  PriceHistorySummary,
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
  series_ticker?: string;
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

interface RawKalshiCandlestick {
  end_period_ts: number;
  price?: { close_dollars?: string; previous_dollars?: string };
  yes_bid?: { close_dollars?: string };
  yes_ask?: { close_dollars?: string };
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

function inferKalshiCategory(raw: RawKalshiMarket, eventCategory?: string): string {
  if (raw.category?.trim()) return raw.category.trim();
  if (eventCategory?.trim()) return eventCategory.trim();
  const t = raw.ticker.toUpperCase();
  if (/^KX(NBA|NFL|NHL|MLB|UFC|NCAA|SOCCER|TENNIS|GOLF)/.test(t)) return "Sports";
  if (/^KX(BTC|ETH|SOL|CRYPTO)/.test(t)) return "Crypto";
  if (/^KX(FED|CPI|GDP|RATE|FOMC|TRUMP|ELECT)/.test(t)) return "Politics & Macro";
  return "General";
}

export function normalizeKalshiMarket(
  raw: RawKalshiMarket,
  eventCategory?: string,
  eventTitle?: string,
  includeRules = true
): NormalizedMarket {
  const yesBid = parseDollarPrice(raw.yes_bid_dollars, raw.yes_bid);
  const yesAsk = parseDollarPrice(raw.yes_ask_dollars, raw.yes_ask);
  const noBid = parseDollarPrice(raw.no_bid_dollars, raw.no_bid);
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
  const seriesTicker = eventTicker.split("-")[0] ?? raw.ticker.split("-")[0];

  return {
    venue: "kalshi",
    currency: "USD",
    role: "real_money",
    id: raw.ticker,
    slug: eventTicker,
    question,
    category: inferKalshiCategory(raw, eventCategory),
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
    ...(includeRules ? { resolutionRules: rules } : {}),
    url: `https://kalshi.com/markets/${eventTicker.toLowerCase()}`,
    venueMeta: {
      eventTicker,
      seriesTicker,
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
    currency: "USD",
    role: "real_money",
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
    microstructure: computeOrderbookMicrostructure(bids, asks, "clob"),
  };
}

export class KalshiAdapter {
  private readonly marketCache = new TtlLruCache<NormalizedMarket[]>("kalshi:markets", 15_000, 64);
  private readonly detailCache = new TtlLruCache<NormalizedMarket>("kalshi:detail", 15_000, 256);
  private readonly bookCache = new TtlLruCache<NormalizedOrderbook>("kalshi:orderbook", 3_000, 256);

  constructor(private readonly http: ResilientHttpClient = new ResilientHttpClient()) {}

  async listActiveMarkets(limit = 120): Promise<NormalizedMarket[]> {
    const capped = Math.min(Math.max(limit, 1), 200);
    return this.marketCache.getOrSet(`active:${capped}`, async () => {
      const [eventsRes, marketsRes] = await Promise.allSettled([
        this.http.getJson<{ events?: RawKalshiEvent[] }>(
          `${KALSHI_BASE}/events?status=open&with_nested_markets=true&limit=50`
        ),
        this.http.getJson<{ markets?: RawKalshiMarket[] }>(
          `${KALSHI_BASE}/markets?status=open&limit=100&mve_filter=exclude`
        ),
      ]);

      const byTicker = new Map<string, NormalizedMarket>();
      if (eventsRes.status === "fulfilled") {
        for (const ev of eventsRes.value.events ?? []) {
          for (const m of ev.markets ?? []) {
            if (m.mve_collection_ticker) continue;
            byTicker.set(m.ticker, normalizeKalshiMarket(m, ev.category, ev.title, false));
          }
        }
      }
      if (marketsRes.status === "fulfilled") {
        for (const m of marketsRes.value.markets ?? []) {
          if (m.mve_collection_ticker || byTicker.has(m.ticker)) continue;
          byTicker.set(m.ticker, normalizeKalshiMarket(m, undefined, undefined, false));
        }
      }

      const list = Array.from(byTicker.values());
      list.sort((a, b) => b.volume24h - a.volume24h || b.liquidity - a.liquidity);
      return list.slice(0, capped);
    });
  }

  async getMarket(ticker: string): Promise<NormalizedMarket> {
    const cleanTicker = ticker.trim().replace(/:(yes|no)$/i, "").toUpperCase();
    return this.detailCache.getOrSet(`market:${cleanTicker}`, async () => {
      const resp = await this.http.getJson<{ market?: RawKalshiMarket }>(
        `${KALSHI_BASE}/markets/${encodeURIComponent(cleanTicker)}`
      );
      if (!resp.market) {
        throw new Error(`Kalshi market not found for ticker "${cleanTicker}"`);
      }
      return normalizeKalshiMarket(resp.market, undefined, undefined, true);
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

  async getPriceHistory(
    ticker: string,
    interval: "6h" | "1d" | "1w" | "1m" = "1d"
  ): Promise<PriceHistorySummary> {
    const cleanTicker = ticker.trim().replace(/:(yes|no)$/i, "").toUpperCase();
    const seriesTicker = cleanTicker.split("-")[0] ?? cleanTicker;
    const nowSec = Math.floor(Date.now() / 1000);
    const windowMap: Record<typeof interval, { seconds: number; periodMinutes: number }> = {
      "6h": { seconds: 6 * 3600, periodMinutes: 1 },
      "1d": { seconds: 24 * 3600, periodMinutes: 60 },
      "1w": { seconds: 7 * 24 * 3600, periodMinutes: 60 },
      "1m": { seconds: 30 * 24 * 3600, periodMinutes: 1440 },
    };
    const cfg = windowMap[interval];
    const startTs = nowSec - cfg.seconds;
    const url = `${KALSHI_BASE}/series/${encodeURIComponent(seriesTicker)}/markets/${encodeURIComponent(cleanTicker)}/candlesticks?period_interval=${cfg.periodMinutes}&start_ts=${startTs}&end_ts=${nowSec}`;

    const resp = await this.http.getJson<{ candlesticks?: RawKalshiCandlestick[] }>(url);
    const points: PriceHistoryPoint[] = [];
    for (const c of resp.candlesticks ?? []) {
      const bid = c.yes_bid?.close_dollars ? Number(c.yes_bid.close_dollars) : NaN;
      const ask = c.yes_ask?.close_dollars ? Number(c.yes_ask.close_dollars) : NaN;
      const close = c.price?.close_dollars
        ? Number(c.price.close_dollars)
        : c.price?.previous_dollars
          ? Number(c.price.previous_dollars)
          : NaN;
      const price =
        Number.isFinite(close) && close > 0
          ? close
          : Number.isFinite(bid) && Number.isFinite(ask)
            ? (bid + ask) / 2
            : NaN;
      if (Number.isFinite(price) && price > 0 && price < 1) {
        points.push({
          timestamp: new Date(c.end_period_ts * 1000).toISOString(),
          price: round(price, 6),
        });
      }
    }

    const summary = summarizePriceHistory(points);
    return {
      venue: "kalshi",
      marketId: cleanTicker,
      tokenId: `${cleanTicker}:yes`,
      interval,
      pointCount: points.length,
      ...summary,
      points: points.slice(-48),
    };
  }

  async health(): Promise<VenueHealth> {
    const endpoint = `${KALSHI_BASE}/events?status=open&limit=1`;
    const started = performance.now();
    try {
      await this.http.getJson<unknown>(endpoint);
      return {
        venue: "kalshi",
        role: "real_money",
        currency: "USD",
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        endpoint,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        venue: "kalshi",
        role: "real_money",
        currency: "USD",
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
