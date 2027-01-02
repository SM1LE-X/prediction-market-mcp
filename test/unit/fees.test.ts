import { describe, expect, test } from "bun:test";
import { computeExecutableEdge, quoteVenueFee } from "../../src/lib/fees.js";
import type { OrderbookLevel } from "../../src/types.js";

describe("venue fee curves", () => {
  test("Kalshi taker fee follows ceil_cent(0.07 * N * P * (1 - P))", () => {
    // 100 contracts at P=0.50 -> 0.07 * 100 * 0.25 = $1.75
    const q = quoteVenueFee({ venue: "kalshi", price: 0.5, shares: 100, role: "taker" });
    expect(q.feeUsd).toBe(1.75);
    expect(q.currency).toBe("USD");
    expect(q.effectivePrice).toBeCloseTo(0.5175, 4);

    // Rounding up to nearest cent: 1 contract at P=0.50 -> 0.0175 -> $0.02
    const q1 = quoteVenueFee({ venue: "kalshi", price: 0.5, shares: 1, role: "taker" });
    expect(q1.feeUsd).toBe(0.02);
  });

  test("Polymarket Nov 2026 parabolic curve applies category-aware rates", () => {
    const crypto = quoteVenueFee({ venue: "polymarket", price: 0.5, shares: 1000, category: "Crypto" });
    const sports = quoteVenueFee({ venue: "polymarket", price: 0.5, shares: 1000, category: "Sports" });
    const politics = quoteVenueFee({ venue: "polymarket", price: 0.5, shares: 1000, category: "Politics" });

    expect(crypto.rateApplied).toBe(0.05);
    expect(crypto.feeUsd).toBeCloseTo(12.5, 4); // 1000 * 0.05 * 0.25
    expect(sports.rateApplied).toBe(0.01);
    expect(sports.feeUsd).toBeCloseTo(2.5, 4);
    expect(politics.rateApplied).toBe(0);
    expect(politics.feeUsd).toBe(0);
  });

  test("Limitless applies 3% parabolic CLOB taker curve", () => {
    const q = quoteVenueFee({ venue: "limitless", price: 0.5, shares: 1000 });
    expect(q.currency).toBe("USDC");
    expect(q.feeUsd).toBeCloseTo(7.5, 4);
  });

  test("Manifold is flagged as MANA_PLAY_MONEY sentiment_signal", () => {
    const q = quoteVenueFee({ venue: "manifold", price: 0.5, shares: 100 });
    expect(q.currency).toBe("MANA_PLAY_MONEY");
    expect(q.venueRole).toBe("sentiment_signal");
    expect(q.warning).toBeDefined();
  });
});

describe("computeExecutableEdge", () => {
  const book: OrderbookLevel[] = [
    { price: 0.50, size: 400, notionalUsd: 200, cumulativeUsd: 200 },
    { price: 0.52, size: 500, notionalUsd: 260, cumulativeUsd: 460 },
    { price: 0.56, size: 1000, notionalUsd: 560, cumulativeUsd: 1020 },
  ];

  test("marks trade NOT_EXECUTABLE when Kalshi fee + slippage wipe out thin quoted edge", () => {
    // Quoted edge is +150 bps (0.515 vs 0.50), but Kalshi fee at 0.50 is ~175 bps -> net edge negative!
    const res = computeExecutableEdge({
      venue: "kalshi",
      marketId: "KXTEST",
      side: "buy_yes",
      asks: book,
      fairProbability: 0.515,
      usdSize: 200,
    });
    expect(res.quotedEdgeBps).toBe(150);
    expect(res.executable).toBe(false);
    expect(res.netEdgeAfterFeesAndSlippageBps!).toBeLessThan(0);
    expect(res.maxExecutableUsd).toBe(0);
  });

  test("marks trade EXECUTABLE with exact maxExecutableUsd when edge clears fees + depth", () => {
    // Fair prob 0.55 on fee-free Polymarket Politics -> levels 0.50 ($200) and 0.52 ($260) are profitable = $460 maxExecutableUsd
    const res = computeExecutableEdge({
      venue: "polymarket",
      marketId: "561229",
      category: "Politics",
      side: "buy_yes",
      asks: book,
      fairProbability: 0.55,
      usdSize: 400,
      bankrollUsd: 10_000,
    });
    expect(res.executable).toBe(true);
    expect(res.maxExecutableUsd).toBeCloseTo(460, 1);
    expect(res.netEdgeAfterFeesAndSlippageBps!).toBeGreaterThan(300);
    expect(res.recommendedKellyStakeUsd).toBeGreaterThan(0);
    expect(res.recommendedKellyStakeUsd).toBeLessThanOrEqual(460);
  });

  test("never marks play-money Manifold as executable real-money edge", () => {
    const res = computeExecutableEdge({
      venue: "manifold",
      marketId: "m1",
      side: "buy_yes",
      asks: book,
      fairProbability: 0.70,
      usdSize: 100,
    });
    expect(res.executable).toBe(false);
    expect(res.venueRole).toBe("sentiment_signal");
  });
});
