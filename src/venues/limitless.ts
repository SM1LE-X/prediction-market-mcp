import { TtlLruCache } from "../lib/cache.js";
import { ResilientHttpClient } from "../lib/http.js";
import {
  computeOrderbookMicrostructure,
  probabilityToAmericanOdds,
  probabilityToDecimalOdds,
  round,
} from "../lib/quant.js";
import type {
  CacheStats,
  MarketStatus,
  NormalizedMarket,
  NormalizedOrderbook,
  OrderbookLevel,
  VenueHealth,
} from "../types.js";

const LIMITLESS_BASE = "https://api.limitless.exchange";

export interface RawLimitlessMarket {
  id: number | string;
  slug: string;
  title: string;
  description?: string;
  conditionId?: string;
  prices?: number[];
  tokens?: { yes?: string; no?: string };
  volume?: string | number;
  volumeFormatted?: string | number;
  liquidity?: string | number;
  liquidityFormatted?: string | number;
  expirationTimestamp?: number;
  categories?: string[];
  tags?: string[];
  status?: string;
  expired?: boolean;
  tradeType?: string;
  marketType?: string;
  markets?: RawLimitlessMarket[];
}

export interface RawLimitlessOrderbook {
  bids?: Array<{ price: number | string; size: number | string; side?: string }>;
  asks?: Array<{ price: number | string; size: number | string; side?: string }>;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const n = Number.parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    });
}

function stripHtml(html: string | undefined): string | null {
  if (!html) return null;
  const text = decodeHtmlEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  return text || null;
}

function toNum(v: string | number | undefined | null): number {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function normalizeLimitlessMarket(raw: RawLimitlessMarket, includeRules = false): NormalizedMarket {
  const yesPrice = Math.min(0.999, Math.max(0.001, toNum(raw.prices?.[0] ?? 0.5)));
  const noPrice = round(Math.max(0.001, Math.min(0.999, raw.prices?.[1] ?? 1 - yesPrice)), 6);

  let status: MarketStatus = "open";
  if (raw.expired || (raw.status ?? "").toUpperCase() === "RESOLVED") status = "closed";

  const volumeTotal = toNum(raw.volumeFormatted ?? (toNum(raw.volume) / 1e6));
  const liquidity = toNum(raw.liquidityFormatted ?? (toNum(raw.liquidity) / 1e6));
  const category = raw.categories?.[0] ?? "Crypto";

  return {
    venue: "limitless",
    currency: "USDC",
    role: "real_money",
    id: raw.slug,
    slug: raw.slug,
    question: raw.title,
    category,
    status,
    outcomes: [
      {
        name: "Yes / Up",
        price: round(yesPrice, 6),
        cents: round(yesPrice * 100, 2),
        americanOdds: probabilityToAmericanOdds(yesPrice),
        decimalOdds: probabilityToDecimalOdds(yesPrice),
        ...(raw.tokens?.yes ? { tokenId: raw.tokens.yes } : {}),
      },
      {
        name: "No / Down",
        price: round(noPrice, 6),
        cents: round(noPrice * 100, 2),
        americanOdds: probabilityToAmericanOdds(noPrice),
        decimalOdds: probabilityToDecimalOdds(noPrice),
        ...(raw.tokens?.no ? { tokenId: raw.tokens.no } : {}),
      },
    ],
    spreadBps: null,
    volume24h: round(volumeTotal, 2),
    volumeTotal: round(volumeTotal, 2),
    liquidity: round(liquidity, 2),
    closeTime: raw.expirationTimestamp ? new Date(raw.expirationTimestamp).toISOString() : null,
    resolutionSource: "Limitless Exchange (Base / Pyth / Chainlink)",
    ...(includeRules ? { resolutionRules: stripHtml(raw.description) } : {}),
    url: `https://limitless.exchange/markets/${raw.slug}`,
    venueMeta: {
      conditionId: raw.conditionId,
      clobTokenIds: [raw.tokens?.yes, raw.tokens?.no].filter((x): x is string => Boolean(x)),
    },
  };
}

/**
 * Limitless CLOB always reports resting sizes in 6-decimal USDC micro-units
 * (e.g. 98000000 = 98 shares, 5000 = 0.005 shares).
 */
function buildLimitlessLevels(
  rawLevels: Array<{ price: number | string; size: number | string }> | undefined,
  sortDir: "asc" | "desc",
  scaleMicroUnits = true
): OrderbookLevel[] {
  const parsed = (rawLevels ?? [])
    .map((l) => {
      const price = toNum(l.price);
      const rawSize = toNum(l.size);
      const size = scaleMicroUnits ? rawSize / 1e6 : rawSize;
      return { price, size };
    })
    .filter((l) => l.price > 0 && l.price < 1 && l.size > 0)
    .sort((a, b) => (sortDir === "asc" ? a.price - b.price : b.price - a.price));

  let cumulative = 0;
  return parsed.map((l) => {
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

export function normalizeLimitlessOrderbook(
  raw: RawLimitlessOrderbook,
  slug: string,
  outcome: "yes" | "no" = "yes"
): NormalizedOrderbook {
  let bids = buildLimitlessLevels(raw.bids, "desc");
  let asks = buildLimitlessLevels(raw.asks, "asc");

  if (outcome === "no") {
    const yesBids = bids;
    const yesAsks = asks;
    bids = buildLimitlessLevels(
      yesAsks.map((l) => ({ price: round(1 - l.price, 6), size: l.size })),
      "desc",
      false
    );
    asks = buildLimitlessLevels(
      yesBids.map((l) => ({ price: round(1 - l.price, 6), size: l.size })),
      "asc",
      false
    );
  }

  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const midpoint =
    bestBid !== null && bestAsk !== null ? round((bestBid + bestAsk) / 2, 6) : bestBid ?? bestAsk;
  const spreadBps =
    bestBid !== null && bestAsk !== null && bestAsk >= bestBid
      ? Math.round((bestAsk - bestBid) * 10_000)
      : null;

  return {
    venue: "limitless",
    currency: "USDC",
    role: "real_money",
    marketId: slug,
    outcome,
    tokenId: `${slug}:${outcome}`,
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

export class LimitlessAdapter {
  private readonly marketCache = new TtlLruCache<NormalizedMarket[]>("limitless:markets", 15_000, 32);
  private readonly detailCache = new TtlLruCache<NormalizedMarket>("limitless:detail", 15_000, 128);
  private readonly bookCache = new TtlLruCache<NormalizedOrderbook>("limitless:orderbook", 3_000, 128);

  constructor(private readonly http: ResilientHttpClient = new ResilientHttpClient()) {}

  async listActiveMarkets(limit = 40): Promise<NormalizedMarket[]> {
    const capped = Math.min(Math.max(limit, 1), 25);
    return this.marketCache.getOrSet(`active:${capped}`, async () => {
      const resp = await this.http.getJson<{ data?: RawLimitlessMarket[] }>(
        `${LIMITLESS_BASE}/markets/active?limit=${capped}`
      );
      const out: NormalizedMarket[] = [];
      for (const raw of resp.data ?? []) {
        if (raw.marketType === "group" && Array.isArray(raw.markets) && raw.markets.length > 0) {
          for (const child of raw.markets) {
            if (!child.slug || child.expired) continue;
            const childTitle =
              child.title && raw.title && !child.title.toLowerCase().includes(raw.title.toLowerCase().slice(0, 12))
                ? `${raw.title} — ${child.title}`
                : child.title || raw.title;
            out.push(
              normalizeLimitlessMarket(
                {
                  ...child,
                  title: childTitle,
                  categories: child.categories?.length ? child.categories : raw.categories,
                  expirationTimestamp: child.expirationTimestamp ?? raw.expirationTimestamp,
                },
                false
              )
            );
          }
        } else if (raw.marketType !== "group") {
          out.push(normalizeLimitlessMarket(raw, false));
        }
      }
      return out.slice(0, Math.max(limit, 25));
    });
  }

  async getMarket(slug: string): Promise<NormalizedMarket> {
    const key = slug.trim();
    return this.detailCache.getOrSet(`market:${key}`, async () => {
      const raw = await this.http.getJson<RawLimitlessMarket>(
        `${LIMITLESS_BASE}/markets/${encodeURIComponent(key)}`
      );
      return normalizeLimitlessMarket(raw, true);
    });
  }

  async getOrderbook(slug: string, outcome: "yes" | "no" = "yes"): Promise<NormalizedOrderbook> {
    const cleanSlug = slug.trim().replace(/:(yes|no)$/i, "");
    return this.bookCache.getOrSet(`book:${cleanSlug}:${outcome}`, async () => {
      try {
        const raw = await this.http.getJson<RawLimitlessOrderbook>(
          `${LIMITLESS_BASE}/markets/${encodeURIComponent(cleanSlug)}/orderbook`
        );
        return normalizeLimitlessOrderbook(raw, cleanSlug, outcome);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("HTTP 404")) {
          // Check if caller passed a multi-outcome group parent slug
          try {
            const detail = await this.http.getJson<RawLimitlessMarket>(
              `${LIMITLESS_BASE}/markets/${encodeURIComponent(cleanSlug)}`
            );
            if (detail.marketType === "group" && Array.isArray(detail.markets) && detail.markets.length > 0) {
              const sample = detail.markets.slice(0, 5).map((c) => c.slug).join(", ");
              throw new Error(
                `Limitless "${cleanSlug}" is a multi-outcome group market without a parent orderbook. Query one of its child market slugs instead (e.g. ${sample}).`
              );
            }
          } catch (inner) {
            if (inner instanceof Error && inner.message.includes("multi-outcome group market")) throw inner;
          }
        }
        throw err;
      }
    });
  }

  async health(): Promise<VenueHealth> {
    const endpoint = `${LIMITLESS_BASE}/markets/active?limit=1`;
    const started = performance.now();
    try {
      await this.http.getJson<unknown>(endpoint);
      return {
        venue: "limitless",
        role: "real_money",
        currency: "USDC",
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        endpoint,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        venue: "limitless",
        role: "real_money",
        currency: "USDC",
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
