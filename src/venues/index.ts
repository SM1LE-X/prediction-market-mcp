import { ResilientHttpClient } from "../lib/http.js";
import type { CacheStats, NormalizedMarket, NormalizedOrderbook, VenueHealth, VenueId } from "../types.js";
import { KalshiAdapter } from "./kalshi.js";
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

export class VenueService {
  readonly polymarket: PolymarketAdapter;
  readonly kalshi: KalshiAdapter;

  constructor(httpClient?: ResilientHttpClient) {
    const client = httpClient ?? new ResilientHttpClient();
    this.polymarket = new PolymarketAdapter(client);
    this.kalshi = new KalshiAdapter(client);
  }

  async searchMarkets(params: SearchMarketsParams = {}): Promise<SearchMarketsResponse> {
    const venueScope = params.venue ?? "all";
    const venuesQueried: VenueId[] =
      venueScope === "all" ? ["polymarket", "kalshi"] : [venueScope];
    const warnings: string[] = [];

    const results = await Promise.allSettled(
      venuesQueried.map((v) =>
        v === "polymarket"
          ? this.polymarket.listActiveMarkets(120)
          : this.kalshi.listActiveMarkets(120)
      )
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
    if (venue === "polymarket") {
      return this.polymarket.getMarket(idOrSlugOrTicker);
    }
    return this.kalshi.getMarket(idOrSlugOrTicker);
  }

  async getOrderbook(
    venue: VenueId,
    marketOrTokenId: string,
    outcome: "yes" | "no" = "yes"
  ): Promise<NormalizedOrderbook> {
    if (venue === "polymarket") {
      return this.polymarket.getOrderbook(marketOrTokenId, outcome);
    }
    return this.kalshi.getOrderbook(marketOrTokenId, outcome);
  }

  async getStatus(): Promise<{
    venues: VenueHealth[];
    caches: CacheStats[];
  }> {
    const venues = await Promise.all([this.polymarket.health(), this.kalshi.health()]);
    return {
      venues,
      caches: [...this.polymarket.cacheStats(), ...this.kalshi.cacheStats()],
    };
  }
}
