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
  NormalizedOutcome,
  OrderbookLevel,
  PriceHistoryPoint,
  PriceHistorySummary,
  SmartMoneyFlowSummary,
  VenueHealth,
} from "../types.js";

const GAMMA_BASE = "https://gamma-api.polymarket.com";
const CLOB_BASE = "https://clob.polymarket.com";
const DATA_API_BASE = "https://data-api.polymarket.com";

export interface RawPolymarketEvent {
  id?: string | number;
  slug?: string;
  title?: string;
  category?: string;
  negRisk?: boolean;
  volume24hr?: number | string;
  liquidity?: number | string;
  markets?: RawPolymarketMarket[];
}

export interface RawPolymarketMarket {
  id: string | number;
  slug?: string;
  question?: string;
  category?: string;
  outcomes?: string | string[];
  outcomePrices?: string | string[];
  clobTokenIds?: string | string[];
  volume24hr?: number | string;
  volumeNum?: number | string;
  volume?: number | string;
  liquidityNum?: number | string;
  liquidity?: number | string;
  endDate?: string;
  bestBid?: number | string;
  bestAsk?: number | string;
  spread?: number | string;
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  conditionId?: string;
  resolutionSource?: string;
  description?: string;
  events?: RawPolymarketEvent[];
}

export interface RawPolymarketBook {
  market?: string;
  asset_id?: string;
  timestamp?: string;
  bids?: Array<{ price: string | number; size: string | number }>;
  asks?: Array<{ price: string | number; size: string | number }>;
}

interface RawDataApiHistoryResponse {
  data?: Array<{ timestamp: number; price: number; resolution_seconds?: number }>;
}

interface RawDataApiTrade {
  proxy_wallet: string;
  side: string;
  token_id: string;
  condition_id: string;
  size: number;
  price: number;
  timestamp: number;
  outcome?: string;
}

interface RawDataApiHoldersGroup {
  token_id: string;
  holders: Array<{
    proxy_wallet: string;
    name?: string;
    pseudonym?: string;
    amount: number;
    outcome_index: number;
  }>;
}

function parseJsonArray(input: string | string[] | undefined): string[] {
  if (!input) return [];
  if (Array.isArray(input)) return input.map(String);
  try {
    const parsed = JSON.parse(input);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function toNum(val: number | string | undefined | null): number {
  if (val === undefined || val === null || val === "") return 0;
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : 0;
}

function inferCategory(raw: RawPolymarketMarket): string {
  const explicit = raw.category || raw.events?.[0]?.category;
  if (explicit && explicit.trim()) return explicit.trim();
  const q = (raw.question ?? "").toLowerCase();
  if (/\b(nba|nfl|mlb|nhl|ufc|fifa|premier league|champions league|super bowl|world cup|tennis|golf|f1|vs\.|match)\b/.test(q)) {
    return "Sports";
  }
  if (/\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|token|airdrop|defi|fdv|satoshi)\b/.test(q)) {
    return "Crypto";
  }
  if (/\b(trump|biden|election|senate|congress|president|ceasefire|tariff|fed|fomc|rate cut|iran|ukraine|china|russia|israel)\b/.test(q)) {
    return "Politics & Macro";
  }
  if (/\b(openai|anthropic|grok|xai|ai|gpt|claude|apple|nvidia|tesla|spacex|ipo)\b/.test(q)) {
    return "Tech & AI";
  }
  return "General";
}

export function normalizePolymarketMarket(raw: RawPolymarketMarket, includeRules = true): NormalizedMarket {
  const outcomeNames = parseJsonArray(raw.outcomes);
  const outcomePrices = parseJsonArray(raw.outcomePrices);
  const clobTokenIds = parseJsonArray(raw.clobTokenIds);

  const outcomes: NormalizedOutcome[] = (outcomeNames.length > 0 ? outcomeNames : ["Yes", "No"]).map((name, idx) => {
    const price = Math.min(1, Math.max(0, toNum(outcomePrices[idx])));
    return {
      name,
      price: round(price, 6),
      cents: round(price * 100, 2),
      americanOdds: probabilityToAmericanOdds(price),
      decimalOdds: probabilityToDecimalOdds(price),
      ...(clobTokenIds[idx] ? { tokenId: clobTokenIds[idx] } : {}),
    };
  });

  const bestBid = raw.bestBid !== undefined && raw.bestBid !== null ? toNum(raw.bestBid) : null;
  const bestAsk = raw.bestAsk !== undefined && raw.bestAsk !== null ? toNum(raw.bestAsk) : null;
  let spreadBps: number | null = null;
  if (raw.spread !== undefined && raw.spread !== null && Number.isFinite(Number(raw.spread))) {
    spreadBps = Math.round(toNum(raw.spread) * 10_000);
  } else if (bestBid !== null && bestAsk !== null && bestAsk >= bestBid) {
    spreadBps = Math.round((bestAsk - bestBid) * 10_000);
  }

  let status: MarketStatus = "open";
  if (raw.closed) status = "closed";
  else if (raw.archived || raw.active === false) status = "suspended";

  const slug = raw.slug ?? String(raw.id);
  const eventSlug = raw.events?.[0]?.slug;
  const url = eventSlug
    ? `https://polymarket.com/event/${eventSlug}`
    : `https://polymarket.com/market/${slug}`;

  return {
    venue: "polymarket",
    currency: "USDC",
    role: "real_money",
    id: String(raw.id),
    slug,
    question: raw.question ?? slug,
    category: inferCategory(raw),
    status,
    outcomes,
    spreadBps,
    volume24h: round(toNum(raw.volume24hr), 2),
    volumeTotal: round(toNum(raw.volumeNum ?? raw.volume), 2),
    liquidity: round(toNum(raw.liquidityNum ?? raw.liquidity), 2),
    closeTime: raw.endDate ?? null,
    resolutionSource: raw.resolutionSource?.trim() || null,
    ...(includeRules ? { resolutionRules: raw.description?.trim() || null } : {}),
    url,
    venueMeta: {
      conditionId: raw.conditionId,
      clobTokenIds,
      yesBid: bestBid,
      yesAsk: bestAsk,
    },
  };
}

function buildLevels(
  rawLevels: Array<{ price: string | number; size: string | number }> | undefined,
  sortDir: "asc" | "desc"
): OrderbookLevel[] {
  const parsed = (rawLevels ?? [])
    .map((l) => ({ price: toNum(l.price), size: toNum(l.size) }))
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

export function normalizePolymarketOrderbook(
  raw: RawPolymarketBook,
  marketId: string,
  tokenId: string,
  outcome: "yes" | "no" = "yes"
): NormalizedOrderbook {
  const bids = buildLevels(raw.bids, "desc");
  const asks = buildLevels(raw.asks, "asc");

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

  const tsNum = raw.timestamp ? Number(raw.timestamp) : NaN;
  const timestamp = Number.isFinite(tsNum) ? new Date(tsNum).toISOString() : new Date().toISOString();

  return {
    venue: "polymarket",
    currency: "USDC",
    role: "real_money",
    marketId,
    outcome,
    tokenId,
    timestamp,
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

export class PolymarketAdapter {
  private readonly marketCache = new TtlLruCache<NormalizedMarket[]>("polymarket:markets", 15_000, 64);
  private readonly detailCache = new TtlLruCache<NormalizedMarket>("polymarket:detail", 15_000, 256);
  private readonly bookCache = new TtlLruCache<NormalizedOrderbook>("polymarket:orderbook", 3_000, 256);
  private readonly eventCache = new TtlLruCache<RawPolymarketEvent[]>("polymarket:events", 15_000, 32);

  constructor(private readonly http: ResilientHttpClient = new ResilientHttpClient()) {}

  async listActiveMarkets(limit = 120, query?: string): Promise<NormalizedMarket[]> {
    const capped = Math.min(Math.max(limit, 1), 200);
    const qNorm = (query ?? "").trim().toLowerCase();
    const cacheKey = `active:${capped}:${qNorm}`;
    return this.marketCache.getOrSet(cacheKey, async () => {
      const topUrl = `${GAMMA_BASE}/markets?active=true&closed=false&limit=${capped}&order=volume24hr&ascending=false`;
      const topRaw = await this.http.getJson<RawPolymarketMarket[]>(topUrl);
      const byId = new Map<string, NormalizedMarket>();
      for (const r of Array.isArray(topRaw) ? topRaw : []) {
        const m = normalizePolymarketMarket(r, false);
        byId.set(m.id, m);
      }

      if (qNorm.length >= 2) {
        try {
          const searchUrl = `${GAMMA_BASE}/public-search?q=${encodeURIComponent(qNorm)}&limit_per_type=10`;
          const searchRes = await this.http.getJson<{ events?: RawPolymarketEvent[] }>(searchUrl);
          for (const ev of searchRes.events ?? []) {
            for (const r of ev.markets ?? []) {
              if (r.closed || r.active === false) continue;
              const m = normalizePolymarketMarket(r, false);
              if (!byId.has(m.id)) byId.set(m.id, m);
            }
          }
        } catch {
          // fallback to top-active list
        }
      }

      return Array.from(byId.values());
    });
  }

  async listActiveEvents(limit = 20): Promise<RawPolymarketEvent[]> {
    return this.eventCache.getOrSet(`events:${limit}`, async () => {
      const url = `${GAMMA_BASE}/events?active=true&closed=false&limit=${limit}&order=volume24hr&ascending=false`;
      const raw = await this.http.getJson<RawPolymarketEvent[]>(url);
      return Array.isArray(raw) ? raw : [];
    });
  }

  async getMarket(idOrSlug: string): Promise<NormalizedMarket> {
    const key = idOrSlug.trim();
    return this.detailCache.getOrSet(`market:${key}`, async () => {
      if (/^\d+$/.test(key)) {
        const raw = await this.http.getJson<RawPolymarketMarket>(`${GAMMA_BASE}/markets/${encodeURIComponent(key)}`);
        return normalizePolymarketMarket(raw, true);
      }
      const list = await this.http.getJson<RawPolymarketMarket[]>(
        `${GAMMA_BASE}/markets?slug=${encodeURIComponent(key)}`
      );
      const first = Array.isArray(list) ? list[0] : undefined;
      if (!first) {
        throw new Error(`Polymarket market not found for id/slug "${key}"`);
      }
      return normalizePolymarketMarket(first, true);
    });
  }

  private async resolveTokenId(marketOrTokenId: string, outcome: "yes" | "no"): Promise<{ marketId: string; tokenId: string }> {
    const trimmed = marketOrTokenId.trim();
    if (/^\d{20,}$/.test(trimmed)) {
      return { marketId: trimmed, tokenId: trimmed };
    }
    const market = await this.getMarket(trimmed);
    const tokens = market.venueMeta?.clobTokenIds ?? [];
    const chosen = outcome === "no" ? tokens[1] : tokens[0];
    if (!chosen) {
      throw new Error(`Polymarket market "${trimmed}" has no CLOB tokenId for outcome "${outcome}"`);
    }
    return { marketId: market.id, tokenId: chosen };
  }

  async getOrderbook(
    marketOrTokenId: string,
    outcome: "yes" | "no" = "yes"
  ): Promise<NormalizedOrderbook> {
    const { marketId, tokenId } = await this.resolveTokenId(marketOrTokenId, outcome);
    return this.bookCache.getOrSet(`book:${tokenId}`, async () => {
      const raw = await this.http.getJson<RawPolymarketBook>(
        `${CLOB_BASE}/book?token_id=${encodeURIComponent(tokenId)}`
      );
      return normalizePolymarketOrderbook(raw, marketId, tokenId, outcome);
    });
  }

  async getPriceHistory(
    marketOrTokenId: string,
    interval: "6h" | "1d" | "1w" | "1m" = "1d",
    outcome: "yes" | "no" = "yes"
  ): Promise<PriceHistorySummary> {
    const { marketId, tokenId } = await this.resolveTokenId(marketOrTokenId, outcome);
    const bucketMap: Record<typeof interval, number> = {
      "6h": 300,
      "1d": 3600,
      "1w": 14400,
      "1m": 86400,
    };
    const url = `${DATA_API_BASE}/v2/prices-history?token_id=${encodeURIComponent(tokenId)}&interval=${interval}&bucket_seconds=${bucketMap[interval]}`;
    const resp = await this.http.getJson<RawDataApiHistoryResponse>(url);
    const points: PriceHistoryPoint[] = (resp.data ?? [])
      .filter((d) => Number.isFinite(d.timestamp) && Number.isFinite(d.price))
      .map((d) => ({
        timestamp: new Date(d.timestamp * 1000).toISOString(),
        price: round(d.price, 6),
      }));

    const summary = summarizePriceHistory(points);
    return {
      venue: "polymarket",
      marketId,
      tokenId,
      interval,
      pointCount: points.length,
      ...summary,
      points: points.slice(-48),
    };
  }

  /**
   * Live Polymarket Data API v2 smart-money / whale flow & top holder concentration.
   */
  async getSmartMoneyFlow(
    idOrSlug: string,
    minTradeUsd = 250
  ): Promise<SmartMoneyFlowSummary> {
    const market = await this.getMarket(idOrSlug);
    const conditionId = market.venueMeta?.conditionId;
    if (!conditionId) {
      throw new Error(`Polymarket market "${idOrSlug}" has no conditionId for Data API v2 lookup`);
    }

    const yesTokenId = market.venueMeta?.clobTokenIds?.[0];
    const [tradesRes, holdersRes] = await Promise.allSettled([
      this.http.getJson<{ data?: RawDataApiTrade[] }>(
        `${DATA_API_BASE}/v2/trades?condition_id=${encodeURIComponent(conditionId)}&limit=50`
      ),
      this.http.getJson<{ data?: RawDataApiHoldersGroup[] }>(
        `${DATA_API_BASE}/v2/holders?condition_id=${encodeURIComponent(conditionId)}&limit=8`
      ),
    ]);

    const trades = tradesRes.status === "fulfilled" ? (tradesRes.value.data ?? []) : [];
    const holderGroups = holdersRes.status === "fulfilled" ? (holdersRes.value.data ?? []) : [];

    let yesBuyVolumeUsd = 0;
    let noBuyVolumeUsd = 0;
    const largeTrades: SmartMoneyFlowSummary["largeTrades"] = [];

    for (const t of trades) {
      const notional = t.size * t.price;
      const isYesToken = yesTokenId ? t.token_id === yesTokenId : (t.outcome ?? "").toLowerCase() === "yes";
      const sideUpper = (t.side ?? "").toUpperCase();

      if ((isYesToken && sideUpper === "BUY") || (!isYesToken && sideUpper === "SELL")) {
        yesBuyVolumeUsd += notional;
      } else {
        noBuyVolumeUsd += notional;
      }

      if (notional >= minTradeUsd) {
        largeTrades.push({
          wallet: t.proxy_wallet,
          side: sideUpper,
          outcome: isYesToken ? "YES" : "NO",
          price: round(t.price, 6),
          sizeShares: round(t.size, 2),
          notionalUsd: round(notional, 2),
          timestamp: new Date(t.timestamp * 1000).toISOString(),
        });
      }
    }

    largeTrades.sort((a, b) => b.notionalUsd - a.notionalUsd);

    const totalFlow = yesBuyVolumeUsd + noBuyVolumeUsd;
    let netFlowDirection: SmartMoneyFlowSummary["netFlowDirection"] = "balanced";
    if (totalFlow > 0) {
      const ratio = (yesBuyVolumeUsd - noBuyVolumeUsd) / totalFlow;
      if (ratio >= 0.2) netFlowDirection = "bullish_yes";
      else if (ratio <= -0.2) netFlowDirection = "bearish_no";
    }

    const topHolders: SmartMoneyFlowSummary["topHolders"] = holderGroups.map((g) => {
      const sumAmt = g.holders.reduce((a, h) => a + (h.amount ?? 0), 0);
      const topAmt = g.holders[0]?.amount ?? 0;
      return {
        outcomeIndex: g.holders[0]?.outcome_index ?? 0,
        tokenId: g.token_id,
        topHolderSharePct: sumAmt > 0 ? round((topAmt / sumAmt) * 100, 2) : null,
        holders: g.holders.slice(0, 5).map((h) => ({
          wallet: h.proxy_wallet,
          name: h.name || h.pseudonym || null,
          amountShares: round(h.amount, 2),
        })),
      };
    });

    return {
      venue: "polymarket",
      marketId: market.id,
      conditionId,
      question: market.question,
      recentTradeCount: trades.length,
      largeTradeThresholdUsd: minTradeUsd,
      largeTrades: largeTrades.slice(0, 12),
      netFlowDirection,
      yesBuyVolumeUsd: round(yesBuyVolumeUsd, 2),
      noBuyVolumeUsd: round(noBuyVolumeUsd, 2),
      topHolders,
    };
  }

  async health(): Promise<VenueHealth> {
    const endpoint = `${GAMMA_BASE}/markets?active=true&closed=false&limit=1`;
    const started = performance.now();
    try {
      await this.http.getJson<unknown>(endpoint);
      return {
        venue: "polymarket",
        role: "real_money",
        currency: "USDC",
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        endpoint,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        venue: "polymarket",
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
    return [this.marketCache.stats(), this.detailCache.stats(), this.bookCache.stats(), this.eventCache.stats()];
  }
}
