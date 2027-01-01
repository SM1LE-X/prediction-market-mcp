import { describe, expect, test } from "bun:test";
import {
  compareBinaryVenues,
  devigOdds,
  oddsToImpliedProbability,
  probabilityToAmericanOdds,
  probabilityToDecimalOdds,
  simulateOrderbookSweep,
  sizeKellyWithMonteCarlo,
} from "../../src/lib/quant.js";
import type { OrderbookLevel } from "../../src/types.js";

describe("quant odds conversions", () => {
  test("converts American, Decimal, and Implied odds accurately", () => {
    expect(oddsToImpliedProbability(-150, "american")).toBeCloseTo(0.6, 5);
    expect(oddsToImpliedProbability(200, "american")).toBeCloseTo(1 / 3, 5);
    expect(oddsToImpliedProbability(2.5, "decimal")).toBeCloseTo(0.4, 5);
    expect(oddsToImpliedProbability(0.62, "implied")).toBeCloseTo(0.62, 5);
    expect(oddsToImpliedProbability(62, "implied")).toBeCloseTo(0.62, 5);

    expect(probabilityToAmericanOdds(0.6)).toBe(-150);
    expect(probabilityToAmericanOdds(0.25)).toBe(300);
    expect(probabilityToDecimalOdds(0.5)).toBe(2);
  });

  test("rejects invalid odds inputs", () => {
    expect(() => oddsToImpliedProbability(50, "american")).toThrow();
    expect(() => oddsToImpliedProbability(1.0, "decimal")).toThrow();
    expect(() => oddsToImpliedProbability(0, "implied")).toThrow();
  });
});

describe("devigOdds", () => {
  test("removes hold on symmetric -110/-110 two-way line", () => {
    const res = devigOdds({ odds: [-110, -110], format: "american" });
    expect(res.overround).toBeCloseTo(1.047619, 4);
    expect(res.holdPct).toBeCloseTo(4.545, 2);
    expect(res.outcomes[0]?.proportionalFairProb).toBeCloseTo(0.5, 4);
    expect(res.outcomes[0]?.powerFairProb).toBeCloseTo(0.5, 4);
    expect(res.outcomes[1]?.powerFairProb).toBeCloseTo(0.5, 4);
  });

  test("Power de-vig shifts favorite higher than proportional (favorite-longshot bias)", () => {
    const res = devigOdds({
      odds: [-300, 220],
      format: "american",
      labels: ["Favorite", "Underdog"],
      targetMarketPrice: 0.70,
      targetOutcomeIndex: 0,
    });
    const fav = res.outcomes[0]!;
    expect(fav.powerFairProb).toBeGreaterThan(fav.proportionalFairProb);
    expect(res.outcomes[0]!.powerFairProb + res.outcomes[1]!.powerFairProb).toBeCloseTo(1, 5);
    expect(res.edgeAnalysis).toBeDefined();
    expect(res.edgeAnalysis!.edgeBpsPower).toBeGreaterThan(0);
    expect(res.edgeAnalysis!.evPctPower).toBeGreaterThan(0);
  });

  test("handles 3-way markets", () => {
    const res = devigOdds({ odds: [2.1, 3.4, 3.8], format: "decimal", labels: ["Home", "Draw", "Away"] });
    const sumPower = res.outcomes.reduce((a, o) => a + o.powerFairProb, 0);
    const sumProp = res.outcomes.reduce((a, o) => a + o.proportionalFairProb, 0);
    expect(sumPower).toBeCloseTo(1, 5);
    expect(sumProp).toBeCloseTo(1, 5);
  });
});

describe("compareBinaryVenues (arbitrage & fees)", () => {
  test("detects guaranteed cross-venue arbitrage and computes exact hedge split", () => {
    // Buy YES at 0.45 on Polymarket + Buy NO at 0.50 on Kalshi -> combined 0.95 -> ~5.263% ROI
    const res = compareBinaryVenues({
      venueAName: "Polymarket",
      venueAYes: 0.45,
      venueANo: 0.56,
      venueAFeeBps: 0,
      venueBName: "Kalshi",
      venueBYes: 0.51,
      venueBNo: 0.50,
      venueBFeeBps: 0,
      totalStakeUsd: 1000,
    });
    expect(res.hasArbitrage).toBe(true);
    expect(res.bestStrategy.combinedEffectiveImplied).toBeCloseTo(0.95, 5);
    expect(res.bestStrategy.netRoiPct).toBeCloseTo(5.263, 2);
    expect(res.bestStrategy.guaranteedProfitUsd).toBeCloseTo(52.63, 1);
    const totalSplit = res.bestStrategy.legs[0].stakeUsd + res.bestStrategy.legs[1].stakeUsd;
    expect(totalSplit).toBeCloseTo(1000, 1);
  });

  test("fees can eliminate a thin raw arbitrage", () => {
    // Raw 0.48 + 0.50 = 0.98, but 300 bps fee on both legs pushes combined > 1.009
    const res = compareBinaryVenues({
      venueAName: "Polymarket",
      venueAYes: 0.48,
      venueANo: 0.53,
      venueAFeeBps: 300,
      venueBName: "Kalshi",
      venueBYes: 0.51,
      venueBNo: 0.50,
      venueBFeeBps: 300,
      totalStakeUsd: 1000,
    });
    expect(res.hasArbitrage).toBe(false);
    expect(res.bestStrategy.grossRoiPct).toBeGreaterThan(0);
    expect(res.bestStrategy.netRoiPct).toBeLessThan(0);
  });
});

describe("simulateOrderbookSweep", () => {
  const asks: OrderbookLevel[] = [
    { price: 0.50, size: 200, notionalUsd: 100, cumulativeUsd: 100 },
    { price: 0.55, size: 200, notionalUsd: 110, cumulativeUsd: 210 },
    { price: 0.60, size: 500, notionalUsd: 300, cumulativeUsd: 510 },
  ];

  test("computes exact VWAP and price impact across multiple levels", () => {
    // $210 buys 200 shares @ 0.50 + 200 shares @ 0.55 = 400 shares -> VWAP = 210 / 400 = 0.525
    const sim = simulateOrderbookSweep(asks, 210);
    expect(sim.fullyFilled).toBe(true);
    expect(sim.filledUsd).toBeCloseTo(210, 2);
    expect(sim.unfilledUsd).toBe(0);
    expect(sim.sharesFilled).toBeCloseTo(400, 4);
    expect(sim.vwapPrice).toBeCloseTo(0.525, 5);
    expect(sim.priceImpactBps).toBe(250);
    expect(sim.levelsConsumed).toBe(2);
  });

  test("reports unfilled USD when book depth is exhausted", () => {
    const sim = simulateOrderbookSweep(asks, 1000);
    expect(sim.fullyFilled).toBe(false);
    expect(sim.filledUsd).toBeCloseTo(510, 2);
    expect(sim.unfilledUsd).toBeCloseTo(490, 2);
    expect(sim.sharesFilled).toBeCloseTo(900, 4);
  });
});

describe("sizeKellyWithMonteCarlo", () => {
  test("computes positive Kelly stake and deterministic Monte Carlo output", () => {
    const run1 = sizeKellyWithMonteCarlo({
      bankrollUsd: 10_000,
      fairProbability: 0.60,
      marketPrice: 0.50,
      kellyMultiplier: 0.25,
      betsPerPath: 100,
      paths: 300,
      seed: 1337,
    });
    const run2 = sizeKellyWithMonteCarlo({
      bankrollUsd: 10_000,
      fairProbability: 0.60,
      marketPrice: 0.50,
      kellyMultiplier: 0.25,
      betsPerPath: 100,
      paths: 300,
      seed: 1337,
    });
    // Full Kelly at p=0.60, b=1 -> f* = 0.20; quarter Kelly -> 0.05 -> $500
    expect(run1.fullKellyFraction).toBeCloseTo(0.2, 5);
    expect(run1.appliedFraction).toBeCloseTo(0.05, 5);
    expect(run1.recommendedStakeUsd).toBeCloseTo(500, 2);
    expect(run1.expectedLogGrowthPerBet).toBeGreaterThan(0);
    expect(run1.monteCarlo).toEqual(run2.monteCarlo);
    expect(run1.monteCarlo.p90FinalBankrollUsd).toBeGreaterThan(run1.monteCarlo.p50FinalBankrollUsd);
    expect(run1.monteCarlo.p50FinalBankrollUsd).toBeGreaterThan(run1.monteCarlo.p10FinalBankrollUsd);
  });

  test("returns 0 stake for negative-EV bet", () => {
    const res = sizeKellyWithMonteCarlo({
      bankrollUsd: 5000,
      fairProbability: 0.45,
      marketPrice: 0.50,
      kellyMultiplier: 0.5,
    });
    expect(res.fullKellyFraction).toBe(0);
    expect(res.recommendedStakeUsd).toBe(0);
  });
});
