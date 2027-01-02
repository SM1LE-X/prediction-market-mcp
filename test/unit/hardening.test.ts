import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { computeExecutableEdge, quoteVenueFee, resolvePolymarketFeeRate } from "../../src/lib/fees.js";
import { devigOdds, sizePortfolioKelly } from "../../src/lib/quant.js";
import { normalizeLimitlessMarket, normalizeLimitlessOrderbook } from "../../src/venues/limitless.js";

describe("Adversarial QA hardening regressions", () => {
  test("Limitless orderbook scales micro-units (<10,000) accurately and never double-divides on outcome=no", () => {
    const raw = {
      bids: [
        { price: 0.45, size: 5_000 },             // 0.005 shares (must NOT become 5,000 shares)
        { price: 0.40, size: 15_000_000_000 },    // 15,000 shares
      ],
      asks: [
        { price: 0.55, size: 20_000_000_000 },    // 20,000 shares
      ],
    };

    const yesBook = normalizeLimitlessOrderbook(raw, "test-slug", "yes");
    expect(yesBook.bids[0]?.size).toBeCloseTo(0.005, 4);
    expect(yesBook.bids[1]?.size).toBeCloseTo(15_000, 2);
    expect(yesBook.asks[0]?.size).toBeCloseTo(20_000, 2);

    const noBook = normalizeLimitlessOrderbook(raw, "test-slug", "no");
    // Inverted YES ask (0.55, 20,000 shares) -> NO bid (0.45, 20,000 shares) — must NOT be double-divided!
    expect(noBook.bids[0]?.price).toBeCloseTo(0.45, 6);
    expect(noBook.bids[0]?.size).toBeCloseTo(20_000, 2);
    expect(noBook.asks[1]?.size).toBeCloseTo(15_000, 2);
  });

  test("Limitless stripHtml decodes HTML entities in resolutionRules", () => {
    const m = normalizeLimitlessMarket(
      {
        id: 1,
        slug: "eth-twap",
        title: "ETH above $4,000?",
        description: "<p>Resolves &quot;Yes&quot; if price &gt;= $4,000 &amp; verified by Chainlink.</p>",
        prices: [0.5, 0.5],
      },
      true
    );
    expect(m.resolutionRules).toBe('Resolves "Yes" if price >= $4,000 & verified by Chainlink.');
  });

  test("sizePortfolioKelly is strictly permutation/order-invariant under high correlation and unequal edges", () => {
    const betsA = [
      { label: "SmallEdge", fairProbability: 0.52, marketPrice: 0.50 },
      { label: "MidEdge", fairProbability: 0.58, marketPrice: 0.50 },
      { label: "BigEdge", fairProbability: 0.72, marketPrice: 0.50 },
    ];
    const betsB = [...betsA].reverse();

    const resA = sizePortfolioKelly({ bankrollUsd: 10_000, bets: betsA, kellyMultiplier: 0.25, correlation: 0.9, maxTotalExposurePct: 50 });
    const resB = sizePortfolioKelly({ bankrollUsd: 10_000, bets: betsB, kellyMultiplier: 0.25, correlation: 0.9, maxTotalExposurePct: 50 });

    const byLabel = (r: typeof resA) =>
      Object.fromEntries(r.allocations.map((a) => [a.label, a.recommendedStakeUsd]));

    expect(byLabel(resA)).toEqual(byLabel(resB));
    expect(resA.totalAllocatedUsd).toBeCloseTo(resB.totalAllocatedUsd, 2);
    for (const alloc of resA.allocations) {
      expect(alloc.recommendedStakeUsd).toBeGreaterThanOrEqual(0);
    }
  });

  test("devigOdds rejects mixed probability (0-1) and percentage (1-100) implied scales", () => {
    expect(() => devigOdds({ odds: [1.1, 0.5], format: "implied" })).toThrow(/Mixed probability/i);
    expect(() => devigOdds({ odds: [0.55, 50], format: "implied" })).toThrow(/Mixed probability/i);
    // Consistent percentage scale still works
    const pct = devigOdds({ odds: [55, 50], format: "implied" });
    expect(pct.overround).toBeCloseTo(1.05, 4);
  });

  test("Polymarket fee category classification and Manifold / extreme-price executable_edge guards", () => {
    expect(resolvePolymarketFeeRate("Politics & Macro")).toBe(0.0);
    expect(resolvePolymarketFeeRate("Bitcoin")).toBe(0.05);
    expect(resolvePolymarketFeeRate("Ethereum")).toBe(0.05);
    expect(resolvePolymarketFeeRate("Finance")).toBe(0.01);

    // Manifold play-money must NEVER recommend a positive USD Kelly stake
    const manifoldEdge = computeExecutableEdge({
      venue: "manifold",
      marketId: "m-1",
      side: "buy_yes",
      asks: [{ price: 0.4, size: 1000, notionalUsd: 400, cumulativeUsd: 400 }],
      fairProbability: 0.7,
      usdSize: 100,
    });
    expect(manifoldEdge.executable).toBe(false);
    expect(manifoldEdge.recommendedKellyStakeUsd).toBe(0);

    // Kalshi 1-contract at 0.99 with $0.01 ceil_cent fee -> effectivePrice = 1.00 (not executable, 0 Kelly)
    const kalshiFee = quoteVenueFee({ venue: "kalshi", price: 0.99, shares: 1 });
    expect(kalshiFee.effectivePrice).toBeGreaterThanOrEqual(1.0);
    const kalshiExtreme = computeExecutableEdge({
      venue: "kalshi",
      marketId: "KX-99",
      side: "buy_yes",
      asks: [{ price: 0.99, size: 1, notionalUsd: 0.99, cumulativeUsd: 0.99 }],
      fairProbability: 0.995,
      usdSize: 0.99,
    });
    expect(kalshiExtreme.executable).toBe(false);
    expect(kalshiExtreme.recommendedKellyStakeUsd).toBe(0);
  });

  test("CLI rejects unknown flags and prints --help to stdout", () => {
    const cliPath = resolve(import.meta.dir, "../../dist/cli.js");
    const bogus = spawnSync("node", [cliPath, "--bogus-flag"], { encoding: "utf8" });
    expect(bogus.status).toBe(1);
    expect(bogus.stderr).toContain("Unknown argument");

    const help = spawnSync("node", [cliPath, "--help"], { encoding: "utf8" });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Usage:");
  });
});
