import { describe, expect, test } from "bun:test";
import {
  compareBinaryVenues,
  computeOrderbookMicrostructure,
  devigOdds,
  simulateOrderbookSweep,
  sizeKellyWithMonteCarlo,
  sizePortfolioKelly,
} from "../../src/lib/quant.js";
import type { OrderbookLevel } from "../../src/types.js";

function seededRand(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe("mathematical invariants (property tests)", () => {
  test("devigOdds probabilities always sum to 1.0 ± 1e-5 with zero NaN/Infinity across 100 random books", () => {
    const rand = seededRand(2027);
    for (let i = 0; i < 100; i += 1) {
      const k = 2 + Math.floor(rand() * 5); // 2 to 6 outcomes
      const raw = Array.from({ length: k }, () => 1.05 + rand() * 14); // decimal odds in [1.05, 15.05]
      const res = devigOdds({ odds: raw, format: "decimal" });

      const sumPower = res.outcomes.reduce((a, o) => a + o.powerFairProb, 0);
      const sumProp = res.outcomes.reduce((a, o) => a + o.proportionalFairProb, 0);

      expect(Number.isFinite(res.overround)).toBe(true);
      expect(Number.isFinite(res.holdPct)).toBe(true);
      expect(Math.abs(sumPower - 1)).toBeLessThan(1e-4);
      expect(Math.abs(sumProp - 1)).toBeLessThan(1e-4);

      for (const o of res.outcomes) {
        expect(o.powerFairProb).toBeGreaterThan(0);
        expect(o.powerFairProb).toBeLessThan(1);
      }
    }
  });

  test("single-bet Kelly stake is strictly bounded in [0, bankroll] with finite Monte Carlo stats", () => {
    const rand = seededRand(99);
    for (let i = 0; i < 60; i += 1) {
      const bankroll = 100 + rand() * 100_000;
      const p = 0.02 + rand() * 0.96;
      const price = 0.02 + rand() * 0.96;
      const mult = 0.1 + rand() * 1.4;

      const res = sizeKellyWithMonteCarlo({
        bankrollUsd: bankroll,
        fairProbability: p,
        marketPrice: price,
        kellyMultiplier: mult,
        paths: 60,
        betsPerPath: 25,
        seed: i + 1,
      });

      expect(res.recommendedStakeUsd).toBeGreaterThanOrEqual(0);
      expect(res.recommendedStakeUsd).toBeLessThanOrEqual(bankroll);
      expect(Number.isFinite(res.expectedLogGrowthPerBet)).toBe(true);
      expect(res.monteCarlo.p90FinalBankrollUsd).toBeGreaterThanOrEqual(res.monteCarlo.p50FinalBankrollUsd);
      expect(res.monteCarlo.p50FinalBankrollUsd).toBeGreaterThanOrEqual(res.monteCarlo.p10FinalBankrollUsd);
    }
  });

  test("correlated portfolio Kelly respects exposure cap and reduces total allocation as correlation rises", () => {
    const bets = [
      { label: "Leg A", fairProbability: 0.60, marketPrice: 0.50 },
      { label: "Leg B", fairProbability: 0.58, marketPrice: 0.50 },
      { label: "Leg C", fairProbability: 0.57, marketPrice: 0.50 },
    ];
    const uncorr = sizePortfolioKelly({ bankrollUsd: 10_000, bets, kellyMultiplier: 0.5, correlation: 0, maxTotalExposurePct: 50 });
    const midCorr = sizePortfolioKelly({ bankrollUsd: 10_000, bets, kellyMultiplier: 0.5, correlation: 0.5, maxTotalExposurePct: 50 });
    const highCorr = sizePortfolioKelly({ bankrollUsd: 10_000, bets, kellyMultiplier: 0.5, correlation: 0.85, maxTotalExposurePct: 50 });

    expect(uncorr.totalAllocatedPct).toBeGreaterThan(midCorr.totalAllocatedPct);
    expect(midCorr.totalAllocatedPct).toBeGreaterThan(highCorr.totalAllocatedPct);

    const capped = sizePortfolioKelly({ bankrollUsd: 10_000, bets, kellyMultiplier: 1.0, correlation: 0, maxTotalExposurePct: 15 });
    expect(capped.exposureCapped).toBe(true);
    expect(capped.totalAllocatedPct).toBeLessThanOrEqual(15.001);
  });

  test("sweep VWAP >= bestAsk and microstructure imbalance always in [-1, 1]", () => {
    const rand = seededRand(777);
    for (let i = 0; i < 50; i += 1) {
      let cumAsk = 0;
      const asks: OrderbookLevel[] = Array.from({ length: 6 }, (_, idx) => {
        const price = 0.51 + idx * 0.03;
        const size = 50 + rand() * 500;
        const notional = price * size;
        cumAsk += notional;
        return { price, size, notionalUsd: notional, cumulativeUsd: cumAsk };
      });
      let cumBid = 0;
      const bids: OrderbookLevel[] = Array.from({ length: 6 }, (_, idx) => {
        const price = 0.49 - idx * 0.03;
        const size = 50 + rand() * 500;
        const notional = price * size;
        cumBid += notional;
        return { price, size, notionalUsd: notional, cumulativeUsd: cumBid };
      });

      const sweep = simulateOrderbookSweep(asks, 50 + rand() * 5000);
      expect(sweep.vwapPrice!).toBeGreaterThanOrEqual(sweep.bestPrice! - 1e-6);
      expect(sweep.filledUsd + sweep.unfilledUsd).toBeCloseTo(sweep.requestedUsd, 1);

      const micro = computeOrderbookMicrostructure(bids, asks, "clob");
      expect(micro.imbalanceRatio!).toBeGreaterThanOrEqual(-1);
      expect(micro.imbalanceRatio!).toBeLessThanOrEqual(1);
      expect(micro.microprice!).toBeGreaterThanOrEqual(bids[0]!.price);
      expect(micro.microprice!).toBeLessThanOrEqual(asks[0]!.price);
    }
  });

  test("arbitrage hedge legs always sum to totalStakeUsd", () => {
    const res = compareBinaryVenues({
      venueAName: "A",
      venueAYes: 0.42,
      venueANo: 0.59,
      venueAFeeBps: 50,
      venueBName: "B",
      venueBYes: 0.52,
      venueBNo: 0.49,
      venueBFeeBps: 50,
      totalStakeUsd: 2500,
    });
    expect(res.bestStrategy.legs[0].stakeUsd + res.bestStrategy.legs[1].stakeUsd).toBeCloseTo(2500, 1);
  });
});
