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

const MANIFOLD_BASE = "https://api.manifold.markets/v0";

export interface RawManifoldMarket {
  id: string;
  slug?: string;
  question: string;
  probability?: number;
  volume?: number;
  volume24Hours?: number;
  totalLiquidity?: number;
  closeTime?: number;
  isResolved?: boolean;
  resolution?: string;
  url?: string;
  outcomeType?: string;
  pool?: { YES?: number; NO?: number };
  p?: number;
  textDescription?: string;
  groupSlugs?: string[];
}

export interface RawManifoldBet {
  id: string;
  createdTime: number;
  probBefore?: number;
  probAfter?: number;
}

function inferManifoldCategory(raw: RawManifoldMarket): string {
  const slugHint = raw.groupSlugs?.[0];
  if (slugHint) {
    return slugHint
      .split("-")
      .map((s) => (s ? s[0]!.toUpperCase() + s.slice(1) : ""))
      .join(" ");
  }
  const q = raw.question.toLowerCase();
  if (/\b(ai|openai|anthropic|gpt|claude|grok|agi|llm)\b/.test(q)) return "Tech & AI";
  if (/\b(nba|nfl|mlb|nhl|fifa|ufc|tennis|soccer)\b/.test(q)) return "Sports";
  if (/\b(bitcoin|btc|eth|crypto|solana)\b/.test(q)) return "Crypto";
  if (/\b(trump|election|senate|fed|president|congress|tariff)\b/.test(q)) return "Politics & Macro";
  return "General";
}

export function normalizeManifoldMarket(raw: RawManifoldMarket, includeRules = false): NormalizedMarket {
  const yesPrice = Math.min(0.999, Math.max(0.001, raw.probability ?? 0.5));
  const noPrice = round(1 - yesPrice, 6);

  let status: MarketStatus = "open";
  if (raw.isResolved) status = "resolved";
  else if (raw.closeTime && raw.closeTime < Date.now()) status = "closed";

  const poolYes = raw.pool?.YES ?? 0;
  const poolNo = raw.pool?.NO ?? 0;
  const liq = raw.totalLiquidity ?? 0;
  const approxSpreadBps = liq > 0 ? Math.max(20, Math.min(500, Math.round((500 / Math.max(liq, 50)) * 100))) : null;

  return {
    venue: "manifold",
    currency: "MANA_PLAY_MONEY",
    role: "sentiment_signal",
    id: raw.id,
    slug: raw.slug ?? raw.id,
    question: raw.question,
    category: inferManifoldCategory(raw),
    status,
    outcomes: [
      {
        name: "Yes",
        price: round(yesPrice, 6),
        cents: round(yesPrice * 100, 2),
        americanOdds: probabilityToAmericanOdds(yesPrice),
        decimalOdds: probabilityToDecimalOdds(yesPrice),
        tokenId: `${raw.id}:yes`,
      },
      {
        name: "No",
        price: round(noPrice, 6),
        cents: round(noPrice * 100, 2),
        americanOdds: probabilityToAmericanOdds(noPrice),
        decimalOdds: probabilityToDecimalOdds(noPrice),
        tokenId: `${raw.id}:no`,
      },
    ],
    spreadBps: approxSpreadBps,
    volume24h: round(raw.volume24Hours ?? 0, 2),
    volumeTotal: round(raw.volume ?? 0, 2),
    liquidity: round(liq, 2),
    closeTime: raw.closeTime ? new Date(raw.closeTime).toISOString() : null,
    resolutionSource: "Manifold Creator / Community Resolution (Play-Money Sentiment)",
    ...(includeRules ? { resolutionRules: raw.textDescription?.trim() || null } : {}),
    url: raw.url ?? `https://manifold.markets/market/${raw.slug ?? raw.id}`,
    venueMeta: {
      ...(poolYes > 0 && poolNo > 0 ? { ammPool: { yes: round(poolYes, 2), no: round(poolNo, 2) } } : {}),
    },
  };
}

export function buildSyntheticManifoldOrderbook(
  market: NormalizedMarket,
  outcome: "yes" | "no" = "yes"
): NormalizedOrderbook {
  const basePrice = outcome === "yes" ? (market.outcomes[0]?.price ?? 0.5) : (market.outcomes[1]?.price ?? 0.5);
  const liq = Math.max(market.liquidity, 100);
  const stepBps = [25, 75, 150, 300, 500, 800, 1200];

  const asks: OrderbookLevel[] = [];
  const bids: OrderbookLevel[] = [];
  let cumAsk = 0;
  let cumBid = 0;

  for (const bps of stepBps) {
    const delta = bps / 10_000;
    const askP = Math.min(0.995, basePrice + delta);
    const bidP = Math.max(0.005, basePrice - delta);
    const levelUsd = Math.max(25, liq * (delta * 1.5));

    if (askP > basePrice && askP < 0.999) {
      const shares = levelUsd / askP;
      cumAsk += levelUsd;
      asks.push({
        price: round(askP, 6),
        size: round(shares, 4),
        notionalUsd: round(levelUsd, 2),
        cumulativeUsd: round(cumAsk, 2),
      });
    }
    if (bidP < basePrice && bidP > 0.001) {
      const shares = levelUsd / bidP;
      cumBid += levelUsd;
      bids.push({
        price: round(bidP, 6),
        size: round(shares, 4),
        notionalUsd: round(levelUsd, 2),
        cumulativeUsd: round(cumBid, 2),
      });
    }
  }

  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const midpoint = bestBid !== null && bestAsk !== null ? round((bestBid + bestAsk) / 2, 6) : basePrice;
  const spreadBps = bestBid !== null && bestAsk !== null ? Math.round((bestAsk - bestBid) * 10_000) : null;

  return {
    venue: "manifold",
    currency: "MANA_PLAY_MONEY",
    role: "sentiment_signal",
    marketId: market.id,
    outcome,
    tokenId: `${market.id}:${outcome}`,
    timestamp: new Date().toISOString(),
    bids,
    asks,
    bestBid,
    bestAsk,
    midpoint,
    spreadBps,
    totalBidDepthUsd: round(cumBid, 2),
    totalAskDepthUsd: round(cumAsk, 2),
    microstructure: computeOrderbookMicrostructure(bids, asks, "cpmm_synthetic"),
  };
}

export class ManifoldAdapter {
  private readonly marketCache = new TtlLruCache<NormalizedMarket[]>("manifold:markets", 15_000, 64);
  private readonly detailCache = new TtlLruCache<NormalizedMarket>("manifold:detail", 15_000, 256);

  constructor(private readonly http: ResilientHttpClient = new ResilientHttpClient()) {}

  async listActiveMarkets(limit = 60, term?: string): Promise<NormalizedMarket[]> {
    const capped = Math.min(Math.max(limit, 1), 100);
    const cacheKey = `active:${capped}:${(term ?? "").toLowerCase()}`;
    return this.marketCache.getOrSet(cacheKey, async () => {
      const params = new URLSearchParams({
        sort: term ? "score" : "liquidity",
        filter: "open",
        contractType: "BINARY",
        limit: String(capped),
      });
      if (term?.trim()) params.set("term", term.trim());
      const raw = await this.http.getJson<RawManifoldMarket[]>(`${MANIFOLD_BASE}/search-markets?${params.toString()}`);
      return (Array.isArray(raw) ? raw : [])
        .filter((m) => m.outcomeType === "BINARY" || m.probability !== undefined)
        .map((m) => normalizeManifoldMarket(m, false));
    });
  }

  async getMarket(idOrSlug: string): Promise<NormalizedMarket> {
    const key = idOrSlug.trim();
    return this.detailCache.getOrSet(`market:${key}`, async () => {
      try {
        const raw = await this.http.getJson<RawManifoldMarket>(`${MANIFOLD_BASE}/market/${encodeURIComponent(key)}`);
        return normalizeManifoldMarket(raw, true);
      } catch {
        const raw = await this.http.getJson<RawManifoldMarket>(`${MANIFOLD_BASE}/slug/${encodeURIComponent(key)}`);
        return normalizeManifoldMarket(raw, true);
      }
    });
  }

  async getOrderbook(idOrSlug: string, outcome: "yes" | "no" = "yes"): Promise<NormalizedOrderbook> {
    const market = await this.getMarket(idOrSlug);
    return buildSyntheticManifoldOrderbook(market, outcome);
  }

  async getPriceHistory(idOrSlug: string, interval = "1d"): Promise<PriceHistorySummary> {
    const market = await this.getMarket(idOrSlug);
    const bets = await this.http.getJson<RawManifoldBet[]>(
      `${MANIFOLD_BASE}/bets?contractId=${encodeURIComponent(market.id)}&limit=100`
    );
    const points: PriceHistoryPoint[] = (Array.isArray(bets) ? bets : [])
      .filter((b) => typeof b.probAfter === "number" && Number.isFinite(b.createdTime))
      .map((b) => ({
        timestamp: new Date(b.createdTime).toISOString(),
        price: round(b.probAfter!, 6),
      }))
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

    const summary = summarizePriceHistory(points);
    return {
      venue: "manifold",
      marketId: market.id,
      tokenId: `${market.id}:yes`,
      interval,
      pointCount: points.length,
      ...summary,
      points: points.slice(-48),
    };
  }

  async health(): Promise<VenueHealth> {
    const endpoint = `${MANIFOLD_BASE}/search-markets?sort=liquidity&filter=open&limit=1`;
    const started = performance.now();
    try {
      await this.http.getJson<unknown>(endpoint);
      return {
        venue: "manifold",
        role: "sentiment_signal",
        currency: "MANA_PLAY_MONEY",
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        endpoint,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        venue: "manifold",
        role: "sentiment_signal",
        currency: "MANA_PLAY_MONEY",
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        endpoint,
        error: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString(),
      };
    }
  }

  cacheStats(): CacheStats[] {
    return [this.marketCache.stats(), this.detailCache.stats()];
  }
}
