import {
  devigOdds,
  simulateOrderbookSweep,
  sizeKellyWithMonteCarlo,
  sizePortfolioKelly,
} from "../src/lib/quant.js";
import type { OrderbookLevel } from "../src/types.js";
import { VenueService } from "../src/venues/index.js";

function benchSync(name: string, iterations: number, fn: () => void) {
  const t0 = performance.now();
  for (let i = 0; i < iterations; i += 1) fn();
  const elapsedMs = performance.now() - t0;
  const opsPerSec = Math.round((iterations / elapsedMs) * 1000);
  const usPerOp = (elapsedMs * 1000) / iterations;
  return { name, iterations, elapsedMs: Number(elapsedMs.toFixed(2)), opsPerSec, usPerOp: Number(usPerOp.toFixed(2)) };
}

const sampleAsks: OrderbookLevel[] = Array.from({ length: 20 }, (_, i) => ({
  price: 0.50 + i * 0.01,
  size: 250,
  notionalUsd: (0.50 + i * 0.01) * 250,
  cumulativeUsd: 0,
}));

const quantResults = [
  benchSync("devig_odds (Power + Proportional, 2-way)", 5000, () => {
    devigOdds({ odds: [-135, 115], format: "american", targetMarketPrice: 0.52 });
  }),
  benchSync("simulate_sweep (20-level CLOB book)", 20000, () => {
    simulateOrderbookSweep(sampleAsks, 2500);
  }),
  benchSync("size_kelly (500 paths x 100 bets Monte Carlo)", 250, () => {
    sizeKellyWithMonteCarlo({ bankrollUsd: 10_000, fairProbability: 0.58, marketPrice: 0.50, kellyMultiplier: 0.25, paths: 500, betsPerPath: 100, seed: 42 });
  }),
  benchSync("size_kelly portfolio (5 correlated bets)", 10000, () => {
    sizePortfolioKelly({
      bankrollUsd: 10_000,
      correlation: 0.4,
      kellyMultiplier: 0.5,
      bets: [
        { label: "A", fairProbability: 0.60, marketPrice: 0.50 },
        { label: "B", fairProbability: 0.58, marketPrice: 0.50 },
        { label: "C", fairProbability: 0.56, marketPrice: 0.50 },
        { label: "D", fairProbability: 0.55, marketPrice: 0.50 },
        { label: "E", fairProbability: 0.54, marketPrice: 0.50 },
      ],
    });
  }),
];

const svc = new VenueService();
const tHealth = performance.now();
const status = await svc.getStatus();
const healthTotalMs = Math.round(performance.now() - tHealth);

const tSearchCold = performance.now();
const searchCold = await svc.searchMarkets({ venue: "all", limit: 15 });
const searchColdMs = Math.round(performance.now() - tSearchCold);

const tSearchWarm = performance.now();
await svc.searchMarkets({ venue: "all", limit: 15 });
const searchWarmMs = Number((performance.now() - tSearchWarm).toFixed(2));

console.log(
  JSON.stringify(
    {
      runtime: `Bun ${Bun.version} (${process.platform}/${process.arch})`,
      timestamp: new Date().toISOString(),
      quantBenchmarks: quantResults,
      liveVenueBenchmarks: {
        parallelHealthTotalMs: healthTotalMs,
        venues: status.venues.map((v) => ({ venue: v.venue, ok: v.ok, latencyMs: v.latencyMs })),
        unifiedSearchColdMs: searchColdMs,
        unifiedSearchWarmCacheMs: searchWarmMs,
        marketsReturned: searchCold.count,
      },
    },
    null,
    2
  )
);
