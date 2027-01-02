import { describe, expect, test } from "bun:test";
import { computeCanonicalEventId } from "../../src/lib/ontology.js";

describe("unit: deterministic canonical event ontology", () => {
  test("same real-world event across Polymarket, Kalshi, and Limitless produces identical canonicalEventId", () => {
    const poly = computeCanonicalEventId({
      question: "Will Bitcoin reach $150,000 in 2027?",
      category: "Crypto",
      closeTime: "2027-12-31T23:59:59Z",
    });
    const kalshi = computeCanonicalEventId({
      question: "BTC above $150k by end of 2027",
      category: "Financials",
      closeTime: "2028-01-01T05:00:00Z",
    });
    const limitless = computeCanonicalEventId({
      question: "Bitcoin price above $150,000 before end of 2027",
      category: "DeFi",
      closeTime: "2027-12-31T23:59:00Z",
    });

    expect(poly.canonicalEventId).toBe(kalshi.canonicalEventId);
    expect(kalshi.canonicalEventId).toBe(limitless.canonicalEventId);
    expect(poly.canonicalEventId).toMatch(/^evt:crypto:bitcoin:gte-150k:2027:[0-9a-f]{6}$/);
  });

  test("same macro event with Fed/FOMC/Federal Reserve aliases resolves identically", () => {
    const a = computeCanonicalEventId({
      question: "Will the Federal Reserve cut interest rates in June 2027?",
      category: "Economics",
      closeTime: "2027-06-30T20:00:00Z",
    });
    const b = computeCanonicalEventId({
      question: "FOMC interest rates cut in Jun 2027",
      category: "Macro",
      closeTime: "2027-06-30T21:00:00Z",
    });
    expect(a.canonicalEventId).toBe(b.canonicalEventId);
    expect(a.category).toBe("macro");
    expect(a.cutoffWindow).toBe("2027-06");
  });

  test("different thresholds, years, or polarities produce distinct canonicalEventIds", () => {
    const btc150 = computeCanonicalEventId({ question: "Will Bitcoin reach $150,000 in 2027?" });
    const btc200 = computeCanonicalEventId({ question: "Will Bitcoin reach $200,000 in 2027?" });
    const btc2028 = computeCanonicalEventId({ question: "Will Bitcoin reach $150,000 in 2028?" });
    const btcBelow = computeCanonicalEventId({ question: "Will Bitcoin fall below $150,000 in 2027?" });

    const ids = new Set([
      btc150.canonicalEventId,
      btc200.canonicalEventId,
      btc2028.canonicalEventId,
      btcBelow.canonicalEventId,
    ]);
    expect(ids.size).toBe(4);
  });
});
