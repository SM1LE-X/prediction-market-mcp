import { TtlLruCache } from "../lib/cache.js";
import { ResilientHttpClient } from "../lib/http.js";
import { probabilityToAmericanOdds, probabilityToDecimalOdds, round } from "../lib/quant.js";
import type {
  CacheStats,
  MarketStatus,
  NormalizedMarket,
  NormalizedOrderbook,
  NormalizedOutcome,
  OrderbookLevel,
  VenueHealth,
} from "../types.js";

const GAMMA_BASE = "https://gamma-api.polymarket.com";
const CLOB_BASE = "https://clob.polymarket.com";

export interface RawPolymarketEvent {
  slug?: string;
  title?: string;
  category?: string;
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
  if (/\b(nba|nfl|mlb|nhl|ufc|fifa|premier league|champions league|super bowl|world cup|tennis|golf|f1|match|win on 20)\b/.test(q)) {
    return "Sports";
  }
  if (/\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|token|airdrop|defi|fdv)\b/.test(q)) {
    return "Crypto";
  }
  if (/\b(trump|biden|election|senate|congress|president|ceasefire|tariff|fed|fomc|rate cut|iran|ukraine|china|russia)\b/.test(q)) {
    return "Politics & Macro";
  }
  if (/\b(openai|anthropic|grok|xai|ai|gpt|claude|apple|nvidia|tesla|spacex|ipo)\b/.test(q)) {
    return "Tech & AI";
  }
  return "General";
}

export function normalizePolymarketMarket(raw: RawPolymarketMarket): NormalizedMarket {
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
    resolutionRules: raw.description?.trim() || null,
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
  };
}

export class PolymarketAdapter {
  private readonly marketCache = new TtlLruCache<NormalizedMarket[]>("polymarket:markets", 15_000, 64);
  private readonly detailCache = new TtlLruCache<NormalizedMarket>("polymarket:detail", 15_000, 256);
  private readonly bookCache = new TtlLruCache<NormalizedOrderbook>("polymarket:orderbook", 3_000, 256);

  constructor(private readonly http: ResilientHttpClient = new ResilientHttpClient()) {}

  async listActiveMarkets(limit = 100): Promise<NormalizedMarket[]> {
    const capped = Math.min(Math.max(limit, 1), 200);
    const cacheKey = `active:${capped}`;
    return this.marketCache.getOrSet(cacheKey, async () => {
      const url = `${GAMMA_BASE}/markets?active=true&closed=false&limit=${capped}&order=volume24hr&ascending=false`;
      const raw = await this.http.getJson<RawPolymarketMarket[]>(url);
      return (Array.isArray(raw) ? raw : []).map(normalizePolymarketMarket);
    });
  }

  async getMarket(idOrSlug: string): Promise<NormalizedMarket> {
    const key = idOrSlug.trim();
    return this.detailCache.getOrSet(`market:${key}`, async () => {
      if (/^\d+$/.test(key)) {
        const raw = await this.http.getJson<RawPolymarketMarket>(`${GAMMA_BASE}/markets/${encodeURIComponent(key)}`);
        return normalizePolymarketMarket(raw);
      }
      const list = await this.http.getJson<RawPolymarketMarket[]>(
        `${GAMMA_BASE}/markets?slug=${encodeURIComponent(key)}`
      );
      const first = Array.isArray(list) ? list[0] : undefined;
      if (!first) {
        throw new Error(`Polymarket market not found for id/slug "${key}"`);
      }
      return normalizePolymarketMarket(first);
    });
  }

  async getOrderbook(
    marketOrTokenId: string,
    outcome: "yes" | "no" = "yes"
  ): Promise<NormalizedOrderbook> {
    const trimmed = marketOrTokenId.trim();
    let tokenId = trimmed;
    let marketId = trimmed;

    // Polymarket CLOB token IDs are very long numeric strings (>20 digits).
    // If given a shorter market id or slug, resolve the market first to get the CLOB token ID.
    if (!/^\d{20,}$/.test(trimmed)) {
      const market = await this.getMarket(trimmed);
      marketId = market.id;
      const tokens = market.venueMeta?.clobTokenIds ?? [];
      const chosen = outcome === "no" ? tokens[1] : tokens[0];
      if (!chosen) {
        throw new Error(`Polymarket market "${trimmed}" has no CLOB tokenId for outcome "${outcome}"`);
      }
      tokenId = chosen;
    }

    return this.bookCache.getOrSet(`book:${tokenId}`, async () => {
      const raw = await this.http.getJson<RawPolymarketBook>(
        `${CLOB_BASE}/book?token_id=${encodeURIComponent(tokenId)}`
      );
      return normalizePolymarketOrderbook(raw, marketId, tokenId, outcome);
    });
  }

  async health(): Promise<VenueHealth> {
    const endpoint = `${GAMMA_BASE}/markets?active=true&closed=false&limit=1`;
    const started = performance.now();
    try {
      await this.http.getJson<unknown>(endpoint);
      return {
        venue: "polymarket",
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        endpoint,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        venue: "polymarket",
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
