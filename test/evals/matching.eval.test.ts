import { describe, expect, test } from "bun:test";
import { evaluateMarketMatch } from "../../src/lib/matcher.js";
import type { NormalizedMarket, VenueId } from "../../src/types.js";

function mk(venue: VenueId, question: string, price = 0.5, closeTime: string | null = null): NormalizedMarket {
  return {
    venue,
    currency: venue === "kalshi" ? "USD" : venue === "manifold" ? "MANA_PLAY_MONEY" : "USDC",
    role: venue === "manifold" ? "sentiment_signal" : "real_money",
    id: question.slice(0, 16),
    slug: "slug",
    question,
    category: "General",
    status: "open",
    outcomes: [
      { name: "Yes", price, cents: price * 100, americanOdds: null, decimalOdds: null },
      { name: "No", price: 1 - price, cents: (1 - price) * 100, americanOdds: null, decimalOdds: null },
    ],
    spreadBps: 50,
    volume24h: 50_000,
    volumeTotal: 200_000,
    liquidity: 100_000,
    closeTime,
    resolutionSource: null,
    url: "https://example.test",
  };
}

describe("eval: entity-based cross-venue market matcher", () => {
  const truePairs: Array<[NormalizedMarket, NormalizedMarket]> = [
    [
      mk("polymarket", "Will JD Vance win the 2028 US Presidential Election?", 0.11),
      mk("kalshi", "Will J.D. Vance win the 2028 United States Presidential Election?", 0.14),
    ],
    [
      mk("polymarket", "Will Bitcoin reach $150k before December 2027?", 0.42),
      mk("kalshi", "Will BTC exceed $150,000 by Dec 2027?", 0.45),
    ],
    [
      mk("polymarket", "Will the Fed increase interest rates by 25 bps in January 2027?", 0.90),
      mk("kalshi", "Will Federal Reserve hike rates by 25 bps in Jan 2027?", 0.87),
    ],
    [
      mk("polymarket", "Will Marine Le Pen win the 2027 French presidential election?", 0.48),
      mk("manifold", "Will Marine Le Pen win the 2027 French presidential election?", 0.44),
    ],
  ];

  const falsePositiveTraps: Array<[string, NormalizedMarket, NormalizedMarket]> = [
    [
      "different target year (2027 vs 2028)",
      mk("polymarket", "Will Bitcoin reach $150k in 2027?", 0.30),
      mk("kalshi", "Will Bitcoin reach $150k in 2028?", 0.55),
    ],
    [
      "different numeric threshold ($100k vs $150k)",
      mk("polymarket", "Will Bitcoin reach $100k in 2027?", 0.72),
      mk("kalshi", "Will Bitcoin reach $150k in 2027?", 0.31),
    ],
    [
      "opposite polarity (hike vs cut)",
      mk("polymarket", "Will the Fed increase interest rates by 25 bps in January 2027?", 0.88),
      mk("kalshi", "Will the Fed decrease interest rates by 25 bps in January 2027?", 0.04),
    ],
    [
      "different month (January vs June)",
      mk("polymarket", "Will the Fed hike rates in January 2027?", 0.88),
      mk("kalshi", "Will the Fed hike rates in June 2027?", 0.40),
    ],
    [
      "different candidate sharing election phrase",
      mk("polymarket", "Will Tom Cotton win the 2028 US Presidential Election?", 0.01),
      mk("manifold", "Will the 2028 US Presidential election happen normally?", 0.70),
    ],
  ];

  test("achieves 100% recall on true cross-venue pairs and 100% precision (0 false positives on traps)", () => {
    let tp = 0;
    for (const [a, b] of truePairs) {
      const res = evaluateMarketMatch(a, b);
      if (res.matched) tp += 1;
    }

    let fp = 0;
    for (const [_label, a, b] of falsePositiveTraps) {
      const res = evaluateMarketMatch(a, b);
      if (res.matched) fp += 1;
    }

    const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
    const recall = tp / truePairs.length;

    expect(fp).toBe(0);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });
});
