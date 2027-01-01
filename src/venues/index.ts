import { ResilientHttpClient } from "../lib/http.js";
import { round } from "../lib/quant.js";
import type {
  CacheStats,
  NormalizedMarket,
  NormalizedOrderbook,
  PriceHistorySummary,
  VenueHealth,
  VenueId,
} from "../types.js";
import { KalshiAdapter } from "./kalshi.js";
import { ManifoldAdapter } from "./manifold.js";
import { PolymarketAdapter } from "./polymarket.js";

export type SearchSort = "volume24h" | "liquidity" | "spread" | "closing_soon";

export interface SearchMarketsParams {
  venue?: "all" | VenueId;
  query?: string;
  category?: string;
  minVolume24h?: number;
  sort?: SearchSort;
  limit?: number;
}

export interface SearchMarketsResponse {
  count: number;
  venuesQueried: VenueId[];
  warnings: string[];
  markets: NormalizedMarket[];
}

export interface DutchBookAnomaly {
  eventSlug: string;
  title: string;
  outcomeCount: number;
  sumYesPrices: number;
  deviationBps: number;
  type: "underround_arb" | "overround_vig";
  volume24h: number;
  url: string;
}

export interface CrossVenueMatch {
  similarity: number;
  divergenceBps: number;
  marketA: { venue: VenueId; id: string; question: string; yesPrice: number; liquidity: number };
  marketB: { venue: VenueId; id: string; question: string; yesPrice: number; liquidity: number };
}

export interface OpportunityScanResult {
  scannedAt: string;
  marketsScanned: number;
  warnings: string[];
  tightestSpreads: Array<{
    venue: VenueId;
    id: string;
    question: string;
    yesPrice: number;
    spreadBps: number;
    volume24h: number;
    liquidity: number;
  }>;
  dutchBookAnomalies: DutchBookAnomaly[];
  crossVenueDivergences: CrossVenueMatch[];
  marketMakingCandidates: Array<{
    venue: VenueId;
    id: string;
    question: string;
    yesPrice: number;
    spreadBps: number;
    volume24h: number;
    liquidity: number;
  }>;
}

const STOPWORDS = new Set([
  "will", "the", "a", "an", "in", "on", "of", "to", "by", "for", "be", "is", "are",
  "at", "or", "and", "before", "after", "through", "between", "this", "that", "any",
  "yes", "no", "market", "win", "above", "below", "over", "under", "more", "than",
]);

function tokenizeQuestion(q: string): Set<string> {
  const words = q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) {
    if (b.has(w)) inter += 1;
  }
  return inter / (a.size + b.size - inter);
}

export class VenueService {
  readonly polymarket: PolymarketAdapter;
  readonly kalshi: KalshiAdapter;
  readonly manifold: ManifoldAdapter;

  constructor(httpClient?: ResilientHttpClient) {
    const client = httpClient ?? new ResilientHttpClient();
    this.polymarket = new PolymarketAdapter(client);
    this.kalshi = new KalshiAdapter(client);
    this.manifold = new ManifoldAdapter(client);
  }

  async searchMarkets(params: SearchMarketsParams = {}): Promise<SearchMarketsResponse> {
    const venueScope = params.venue ?? "all";
    const venuesQueried: VenueId[] =
      venueScope === "all" ? ["polymarket", "kalshi", "manifold"] : [venueScope];
    const warnings: string[] = [];

    const results = await Promise.allSettled(
      venuesQueried.map((v) => {
        if (v === "polymarket") return this.polymarket.listActiveMarkets(120, params.query);
        if (v === "kalshi") return this.kalshi.listActiveMarkets(120);
        return this.manifold.listActiveMarkets(60, params.query);
      })
    );

    let markets: NormalizedMarket[] = [];
    results.forEach((res, idx) => {
      const venue = venuesQueried[idx];
      if (res.status === "fulfilled") {
        markets.push(...res.value);
      } else {
        warnings.push(
          `${venue} fetch failed: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`
        );
      }
    });

    if (params.query && params.query.trim()) {
      const tokens = params.query.trim().toLowerCase().split(/\s+/);
      markets = markets.filter((m) => {
        const haystack = `${m.question} ${m.slug} ${m.id} ${m.category}`.toLowerCase();
        return tokens.every((t) => haystack.includes(t));
      });
    }

    if (params.category && params.category.trim()) {
      const cat = params.category.trim().toLowerCase();
      markets = markets.filter((m) => m.category.toLowerCase().includes(cat));
    }

    if (params.minVolume24h !== undefined && params.minVolume24h > 0) {
      markets = markets.filter((m) => m.volume24h >= params.minVolume24h!);
    }

    const sort = params.sort ?? "volume24h";
    markets.sort((a, b) => {
      switch (sort) {
        case "liquidity":
          return b.liquidity - a.liquidity;
        case "spread": {
          const sa = a.spreadBps ?? Number.MAX_SAFE_INTEGER;
          const sb = b.spreadBps ?? Number.MAX_SAFE_INTEGER;
          return sa - sb;
        }
        case "closing_soon": {
          const ta = a.closeTime ? Date.parse(a.closeTime) : Number.MAX_SAFE_INTEGER;
          const tb = b.closeTime ? Date.parse(b.closeTime) : Number.MAX_SAFE_INTEGER;
          return ta - tb;
        }
        case "volume24h":
        default:
          return b.volume24h - a.volume24h || b.liquidity - a.liquidity;
      }
    });

    const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
    const sliced = markets.slice(0, limit);

    return {
      count: sliced.length,
      venuesQueried,
      warnings,
      markets: sliced,
    };
  }

  async getMarket(venue: VenueId, idOrSlugOrTicker: string): Promise<NormalizedMarket> {
    if (venue === "polymarket") return this.polymarket.getMarket(idOrSlugOrTicker);
    if (venue === "kalshi") return this.kalshi.getMarket(idOrSlugOrTicker);
    return this.manifold.getMarket(idOrSlugOrTicker);
  }

  async getOrderbook(
    venue: VenueId,
    marketOrTokenId: string,
    outcome: "yes" | "no" = "yes"
  ): Promise<NormalizedOrderbook> {
    if (venue === "polymarket") return this.polymarket.getOrderbook(marketOrTokenId, outcome);
    if (venue === "kalshi") return this.kalshi.getOrderbook(marketOrTokenId, outcome);
    return this.manifold.getOrderbook(marketOrTokenId, outcome);
  }

  async getPriceHistory(
    venue: VenueId,
    marketOrTokenId: string,
    interval: "6h" | "1d" | "1w" | "1m" = "1d",
    outcome: "yes" | "no" = "yes"
  ): Promise<PriceHistorySummary> {
    if (venue === "polymarket") return this.polymarket.getPriceHistory(marketOrTokenId, interval, outcome);
    if (venue === "kalshi") return this.kalshi.getPriceHistory(marketOrTokenId, interval);
    return this.manifold.getPriceHistory(marketOrTokenId, interval);
  }

  async scanOpportunities(opts: {
    minVolume24h?: number;
    minDivergenceBps?: number;
    limit?: number;
  } = {}): Promise<OpportunityScanResult> {
    const minVol = opts.minVolume24h ?? 1000;
    const minDivBps = opts.minDivergenceBps ?? 150;
    const limit = Math.min(Math.max(opts.limit ?? 8, 1), 25);
    const warnings: string[] = [];

    const [polyRes, kalshiRes, manifoldRes, eventsRes] = await Promise.allSettled([
      this.polymarket.listActiveMarkets(100),
      this.kalshi.listActiveMarkets(100),
      this.manifold.listActiveMarkets(60),
      this.polymarket.listActiveEvents(20),
    ]);

    const poly = polyRes.status === "fulfilled" ? polyRes.value : (warnings.push("polymarket scan failed"), []);
    const kalshi = kalshiRes.status === "fulfilled" ? kalshiRes.value : (warnings.push("kalshi scan failed"), []);
    const manifold = manifoldRes.status === "fulfilled" ? manifoldRes.value : (warnings.push("manifold scan failed"), []);
    const events = eventsRes.status === "fulfilled" ? eventsRes.value : [];

    const allMarkets = [...poly, ...kalshi, ...manifold];

    // 1. Tightest spreads on genuinely liquid markets
    const tightestSpreads = allMarkets
      .filter((m) => m.spreadBps !== null && m.spreadBps > 0 && (m.volume24h >= minVol || m.liquidity >= 25_000))
      .filter((m) => {
        const p = m.outcomes[0]?.price ?? 0;
        return p >= 0.05 && p <= 0.95;
      })
      .sort((a, b) => (a.spreadBps ?? 9999) - (b.spreadBps ?? 9999) || b.volume24h - a.volume24h)
      .slice(0, limit)
      .map((m) => ({
        venue: m.venue,
        id: m.id,
        question: m.question,
        yesPrice: m.outcomes[0]?.price ?? 0,
        spreadBps: m.spreadBps!,
        volume24h: m.volume24h,
        liquidity: m.liquidity,
      }));

    // 2. Multi-outcome Polymarket negRisk Dutch-book / overround anomalies
    const dutchBookAnomalies: DutchBookAnomaly[] = [];
    for (const ev of events) {
      if (!ev.negRisk) continue;
      const openSub = (ev.markets ?? []).filter((m) => !m.closed && m.active);
      if (openSub.length < 3) continue;
      let sumYes = 0;
      for (const sm of openSub) {
        try {
          const prices = typeof sm.outcomePrices === "string" ? JSON.parse(sm.outcomePrices) : sm.outcomePrices;
          sumYes += Number(prices?.[0] ?? 0);
        } catch {
          // skip
        }
      }
      if (sumYes <= 0.5 || sumYes >= 1.5) continue;
      const devBps = Math.round((sumYes - 1) * 10_000);
      if (Math.abs(devBps) >= 50) {
        dutchBookAnomalies.push({
          eventSlug: ev.slug ?? String(ev.id ?? ""),
          title: ev.title ?? ev.slug ?? "Untitled Event",
          outcomeCount: openSub.length,
          sumYesPrices: round(sumYes, 4),
          deviationBps: devBps,
          type: devBps < 0 ? "underround_arb" : "overround_vig",
          volume24h: round(Number(ev.volume24hr ?? 0), 2),
          url: `https://polymarket.com/event/${ev.slug ?? ""}`,
        });
      }
    }
    dutchBookAnomalies.sort((a, b) => Math.abs(b.deviationBps) - Math.abs(a.deviationBps));

    // 3. Cross-venue candidate matches (Polymarket <-> Kalshi <-> Manifold)
    const tokenized = allMarkets.map((m) => ({ m, tokens: tokenizeQuestion(m.question) }));
    const crossVenueDivergences: CrossVenueMatch[] = [];
    for (let i = 0; i < tokenized.length; i += 1) {
      const a = tokenized[i]!;
      for (let j = i + 1; j < tokenized.length; j += 1) {
        const b = tokenized[j]!;
        if (a.m.venue === b.m.venue) continue;
        const sim = jaccardSimilarity(a.tokens, b.tokens);
        if (sim < 0.38) continue;
        const pA = a.m.outcomes[0]?.price ?? 0;
        const pB = b.m.outcomes[0]?.price ?? 0;
        const divBps = Math.round(Math.abs(pA - pB) * 10_000);
        if (divBps >= minDivBps) {
          crossVenueDivergences.push({
            similarity: round(sim, 3),
            divergenceBps: divBps,
            marketA: { venue: a.m.venue, id: a.m.id, question: a.m.question, yesPrice: pA, liquidity: a.m.liquidity },
            marketB: { venue: b.m.venue, id: b.m.id, question: b.m.question, yesPrice: pB, liquidity: b.m.liquidity },
          });
        }
      }
    }
    crossVenueDivergences.sort((a, b) => b.similarity * b.divergenceBps - a.similarity * a.divergenceBps);

    // 4. Market-making candidates (wide spread + decent liquidity + non-extreme price)
    const marketMakingCandidates = allMarkets
      .filter((m) => m.spreadBps !== null && m.spreadBps >= 150 && m.liquidity >= 5000)
      .filter((m) => {
        const p = m.outcomes[0]?.price ?? 0;
        return p >= 0.12 && p <= 0.88;
      })
      .sort((a, b) => (b.spreadBps ?? 0) * Math.log10(b.liquidity + 10) - (a.spreadBps ?? 0) * Math.log10(a.liquidity + 10))
      .slice(0, limit)
      .map((m) => ({
        venue: m.venue,
        id: m.id,
        question: m.question,
        yesPrice: m.outcomes[0]?.price ?? 0,
        spreadBps: m.spreadBps!,
        volume24h: m.volume24h,
        liquidity: m.liquidity,
      }));

    return {
      scannedAt: new Date().toISOString(),
      marketsScanned: allMarkets.length,
      warnings,
      tightestSpreads,
      dutchBookAnomalies: dutchBookAnomalies.slice(0, limit),
      crossVenueDivergences: crossVenueDivergences.slice(0, limit),
      marketMakingCandidates,
    };
  }

  async getStatus(): Promise<{
    venues: VenueHealth[];
    caches: CacheStats[];
  }> {
    const venues = await Promise.all([
      this.polymarket.health(),
      this.kalshi.health(),
      this.manifold.health(),
    ]);
    return {
      venues,
      caches: [
        ...this.polymarket.cacheStats(),
        ...this.kalshi.cacheStats(),
        ...this.manifold.cacheStats(),
      ],
    };
  }
}
