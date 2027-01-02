import { ResilientHttpClient } from "../lib/http.js";
import { evaluateMarketMatch } from "../lib/matcher.js";
import { canonicalizeMarket } from "../lib/ontology.js";
import { round } from "../lib/quant.js";
import type {
  CacheStats,
  NormalizedMarket,
  NormalizedOrderbook,
  PriceHistorySummary,
  SmartMoneyFlowSummary,
  VenueHealth,
  VenueId,
} from "../types.js";
import { KalshiAdapter } from "./kalshi.js";
import { LimitlessAdapter } from "./limitless.js";
import { ManifoldAdapter } from "./manifold.js";
import { PolymarketAdapter } from "./polymarket.js";

export type SearchSort = "volume24h" | "liquidity" | "spread" | "closing_soon";

export interface SearchMarketsParams {
  venue?: "all" | "real_money" | VenueId;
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
  canonicalEventId?: string;
  confidence: number;
  divergenceBps: number;
  isRealMoneyArbCandidate: boolean;
  matchReasons: string[];
  resolutionRiskWarning?: string;
  marketA: { venue: VenueId; role: string; id: string; question: string; yesPrice: number; liquidity: number };
  marketB: { venue: VenueId; role: string; id: string; question: string; yesPrice: number; liquidity: number };
}

export interface OpportunityScanResult {
  scannedAt: string;
  marketsScanned: number;
  realMoneyVenues: VenueId[];
  sentimentVenues: VenueId[];
  warnings: string[];
  tightestSpreads: Array<{
    venue: VenueId;
    currency: string;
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
    currency: string;
    id: string;
    question: string;
    yesPrice: number;
    spreadBps: number;
    volume24h: number;
    liquidity: number;
  }>;
}

export class VenueService {
  readonly polymarket: PolymarketAdapter;
  readonly kalshi: KalshiAdapter;
  readonly limitless: LimitlessAdapter;
  readonly manifold: ManifoldAdapter;

  constructor(httpClient?: ResilientHttpClient) {
    const client = httpClient ?? new ResilientHttpClient();
    this.polymarket = new PolymarketAdapter(client);
    this.kalshi = new KalshiAdapter(client);
    this.limitless = new LimitlessAdapter(client);
    this.manifold = new ManifoldAdapter(client);
  }

  async searchMarkets(params: SearchMarketsParams = {}): Promise<SearchMarketsResponse> {
    const scope = params.venue ?? "all";
    const venuesQueried: VenueId[] =
      scope === "all"
        ? ["polymarket", "kalshi", "limitless", "manifold"]
        : scope === "real_money"
          ? ["polymarket", "kalshi", "limitless"]
          : [scope];
    const warnings: string[] = [];

    const results = await Promise.allSettled(
      venuesQueried.map((v) => {
        if (v === "polymarket") return this.polymarket.listActiveMarkets(120, params.query);
        if (v === "kalshi") return this.kalshi.listActiveMarkets(120);
        if (v === "limitless") return this.limitless.listActiveMarkets(40);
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

    const limit = Math.min(Math.max(params.limit ?? 15, 1), 100);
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
    if (venue === "limitless") return this.limitless.getMarket(idOrSlugOrTicker);
    return this.manifold.getMarket(idOrSlugOrTicker);
  }

  async getOrderbook(
    venue: VenueId,
    marketOrTokenId: string,
    outcome: "yes" | "no" = "yes"
  ): Promise<NormalizedOrderbook> {
    if (venue === "polymarket") return this.polymarket.getOrderbook(marketOrTokenId, outcome);
    if (venue === "kalshi") return this.kalshi.getOrderbook(marketOrTokenId, outcome);
    if (venue === "limitless") return this.limitless.getOrderbook(marketOrTokenId, outcome);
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
    if (venue === "manifold") return this.manifold.getPriceHistory(marketOrTokenId, interval);
    throw new Error("Limitless Exchange does not expose a public historical candlestick endpoint yet; use get_orderbook for live CLOB quotes.");
  }

  async getSmartMoneyFlow(idOrSlug: string, minTradeUsd = 250): Promise<SmartMoneyFlowSummary> {
    return this.polymarket.getSmartMoneyFlow(idOrSlug, minTradeUsd);
  }

  /**
   * Entity-based cross-venue contract matcher: given a source market (or question),
   * finds high-confidence counterparts on other venues with resolution-risk warnings.
   */
  async matchMarket(params: {
    venue: VenueId;
    id: string;
    includeSentiment?: boolean;
    limit?: number;
  }): Promise<{
    canonicalEventId: string;
    source: NormalizedMarket;
    matches: CrossVenueMatch[];
  }> {
    const source = await this.getMarket(params.venue, params.id);
    const sourceCanonicalId = canonicalizeMarket(source).canonicalEventId;
    const otherVenues: VenueId[] = (["polymarket", "kalshi", "limitless", "manifold"] as VenueId[]).filter(
      (v) => v !== params.venue && (params.includeSentiment !== false || v !== "manifold")
    );

    const searchTokens = source.question
      .replace(/[^a-zA-Z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4)
      .slice(0, 3)
      .join(" ");

    const candidatesRes = await Promise.allSettled(
      otherVenues.map((v) =>
        this.searchMarkets({ venue: v, query: searchTokens || undefined, limit: 40 })
      )
    );

    const matches: CrossVenueMatch[] = [];
    for (const r of candidatesRes) {
      if (r.status !== "fulfilled") continue;
      for (const cand of r.value.markets) {
        const evalRes = evaluateMarketMatch(source, cand);
        if (!evalRes.matched) continue;
        const isRealMoney = source.role === "real_money" && cand.role === "real_money";
        matches.push({
          canonicalEventId: sourceCanonicalId,
          confidence: evalRes.confidence,
          divergenceBps: evalRes.priceDivergenceBps,
          isRealMoneyArbCandidate: isRealMoney && evalRes.priceDivergenceBps >= 100,
          matchReasons: evalRes.matchReasons,
          ...(evalRes.resolutionRiskWarning ? { resolutionRiskWarning: evalRes.resolutionRiskWarning } : {}),
          marketA: {
            venue: source.venue,
            role: source.role,
            id: source.id,
            question: source.question,
            yesPrice: source.outcomes[0]?.price ?? 0,
            liquidity: source.liquidity,
          },
          marketB: {
            venue: cand.venue,
            role: cand.role,
            id: cand.id,
            question: cand.question,
            yesPrice: cand.outcomes[0]?.price ?? 0,
            liquidity: cand.liquidity,
          },
        });
      }
    }

    matches.sort((a, b) => b.confidence - a.confidence || b.divergenceBps - a.divergenceBps);
    return {
      canonicalEventId: sourceCanonicalId,
      source,
      matches: matches.slice(0, params.limit ?? 5),
    };
  }

  async scanOpportunities(opts: {
    minVolume24h?: number;
    minDivergenceBps?: number;
    includeSentiment?: boolean;
    limit?: number;
  } = {}): Promise<OpportunityScanResult> {
    const minVol = opts.minVolume24h ?? 1000;
    const minDivBps = opts.minDivergenceBps ?? 150;
    const limit = Math.min(Math.max(opts.limit ?? 6, 1), 25);
    const warnings: string[] = [];

    const [polyRes, kalshiRes, limRes, manifoldRes, eventsRes] = await Promise.allSettled([
      this.polymarket.listActiveMarkets(100),
      this.kalshi.listActiveMarkets(100),
      this.limitless.listActiveMarkets(40),
      this.manifold.listActiveMarkets(60),
      this.polymarket.listActiveEvents(20),
    ]);

    const poly = polyRes.status === "fulfilled" ? polyRes.value : (warnings.push("polymarket scan failed"), []);
    const kalshi = kalshiRes.status === "fulfilled" ? kalshiRes.value : (warnings.push("kalshi scan failed"), []);
    const limitless = limRes.status === "fulfilled" ? limRes.value : (warnings.push("limitless scan failed"), []);
    const manifold = manifoldRes.status === "fulfilled" ? manifoldRes.value : (warnings.push("manifold scan failed"), []);
    const events = eventsRes.status === "fulfilled" ? eventsRes.value : [];

    const realMoneyMarkets = [...poly, ...kalshi, ...limitless];
    const allMarkets = opts.includeSentiment === false ? realMoneyMarkets : [...realMoneyMarkets, ...manifold];

    // 1. Tightest spreads on real-money liquid markets ONLY
    const tightestSpreads = realMoneyMarkets
      .filter((m) => m.spreadBps !== null && m.spreadBps > 0 && (m.volume24h >= minVol || m.liquidity >= 25_000))
      .filter((m) => {
        const p = m.outcomes[0]?.price ?? 0;
        return p >= 0.05 && p <= 0.95;
      })
      .sort((a, b) => (a.spreadBps ?? 9999) - (b.spreadBps ?? 9999) || b.volume24h - a.volume24h)
      .slice(0, limit)
      .map((m) => ({
        venue: m.venue,
        currency: m.currency,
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

    // 3. Entity-based cross-venue matching (replaces naive Jaccard!)
    const crossVenueDivergences: CrossVenueMatch[] = [];
    for (let i = 0; i < allMarkets.length; i += 1) {
      const a = allMarkets[i]!;
      for (let j = i + 1; j < allMarkets.length; j += 1) {
        const b = allMarkets[j]!;
        if (a.venue === b.venue) continue;
        const ev = evaluateMarketMatch(a, b);
        if (!ev.matched || ev.priceDivergenceBps < minDivBps) continue;
        const isRealMoney = a.role === "real_money" && b.role === "real_money";
        crossVenueDivergences.push({
          confidence: ev.confidence,
          divergenceBps: ev.priceDivergenceBps,
          isRealMoneyArbCandidate: isRealMoney,
          matchReasons: ev.matchReasons,
          ...(ev.resolutionRiskWarning ? { resolutionRiskWarning: ev.resolutionRiskWarning } : {}),
          marketA: { venue: a.venue, role: a.role, id: a.id, question: a.question, yesPrice: a.outcomes[0]?.price ?? 0, liquidity: a.liquidity },
          marketB: { venue: b.venue, role: b.role, id: b.id, question: b.question, yesPrice: b.outcomes[0]?.price ?? 0, liquidity: b.liquidity },
        });
      }
    }
    crossVenueDivergences.sort(
      (a, b) =>
        Number(b.isRealMoneyArbCandidate) - Number(a.isRealMoneyArbCandidate) ||
        b.confidence * b.divergenceBps - a.confidence * a.divergenceBps
    );

    // 4. Market-making candidates (real-money venues only)
    const marketMakingCandidates = realMoneyMarkets
      .filter((m) => m.spreadBps !== null && m.spreadBps >= 150 && m.liquidity >= 5000)
      .filter((m) => {
        const p = m.outcomes[0]?.price ?? 0;
        return p >= 0.12 && p <= 0.88;
      })
      .sort((a, b) => (b.spreadBps ?? 0) * Math.log10(b.liquidity + 10) - (a.spreadBps ?? 0) * Math.log10(a.liquidity + 10))
      .slice(0, limit)
      .map((m) => ({
        venue: m.venue,
        currency: m.currency,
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
      realMoneyVenues: ["polymarket", "kalshi", "limitless"],
      sentimentVenues: ["manifold"],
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
      this.limitless.health(),
      this.manifold.health(),
    ]);
    return {
      venues,
      caches: [
        ...this.polymarket.cacheStats(),
        ...this.kalshi.cacheStats(),
        ...this.limitless.cacheStats(),
        ...this.manifold.cacheStats(),
      ],
    };
  }
}
