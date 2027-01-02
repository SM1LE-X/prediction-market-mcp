import { describe, expect, test } from "bun:test";
import { diffResolutionRisk, type ResolutionContractSpec, type ResolutionVerdict } from "../../src/lib/resolution-diff.js";

interface ResolutionEvalCase {
  name: string;
  specA: ResolutionContractSpec;
  specB: ResolutionContractSpec;
  expectedVerdict: ResolutionVerdict;
  expectedArbSafe: boolean;
}

const EVAL_CASES: ResolutionEvalCase[] = [
  {
    name: "IDENTICAL: same FOMC official statement, same cutoff, same void rule",
    specA: {
      venue: "polymarket",
      question: "Will the Federal Reserve cut interest rates in June 2027?",
      resolutionSource: "Federal Reserve FOMC official statement (federalreserve.gov)",
      resolutionRules: "Resolves Yes if the FOMC official statement announces a target range reduction. If postponed, rolls over to rescheduled meeting.",
      closeTime: "2027-06-18T18:00:00Z",
    },
    specB: {
      venue: "kalshi",
      question: "FOMC rate cut in June 2027",
      resolutionSource: "Federal Reserve official FOMC statement",
      resolutionRules: "Settled strictly on the official Federal Reserve FOMC statement. If postponed, rolls over to rescheduled meeting.",
      closeTime: "2027-06-18T18:00:00Z",
    },
    expectedVerdict: "IDENTICAL",
    expectedArbSafe: true,
  },
  {
    name: "TIMING_GAP: identical BLS CPI source & rules, but 48-hour cutoff mismatch",
    specA: {
      venue: "polymarket",
      question: "US CPI above 3.0% in May 2027",
      resolutionSource: "Bureau of Labor Statistics (bls.gov) CPI-U",
      resolutionRules: "Resolves Yes if official BLS CPI-U YoY is at or above 3.0%.",
      closeTime: "2027-06-12T12:30:00Z",
    },
    specB: {
      venue: "kalshi",
      question: "US CPI at or above 3.0% in May 2027",
      resolutionSource: "BLS official CPI-U release",
      resolutionRules: "Resolves Yes if Bureau of Labor Statistics CPI-U is at or above 3.0%.",
      closeTime: "2027-06-14T12:30:00Z",
    },
    expectedVerdict: "TIMING_GAP",
    expectedArbSafe: false,
  },
  {
    name: "DIVERGENCE_TRAP: AP media election call vs official inauguration / swearing-in",
    specA: {
      venue: "polymarket",
      question: "Will JD Vance win the 2028 Presidential Election?",
      resolutionRules: "Resolves Yes when Associated Press (AP) and major news networks call the race.",
      closeTime: "2028-11-10T00:00:00Z",
    },
    specB: {
      venue: "kalshi",
      question: "JD Vance inaugurated as US President in 2029",
      resolutionRules: "Resolves Yes only if JD Vance is officially sworn in and inaugurated as President after Congress certifies the Electoral College.",
      closeTime: "2028-11-10T00:00:00Z",
    },
    expectedVerdict: "DIVERGENCE_TRAP",
    expectedArbSafe: false,
  },
  {
    name: "DIVERGENCE_TRAP: intraday touch vs daily closing price",
    specA: {
      venue: "polymarket",
      question: "Will Bitcoin reach $150,000 in 2027?",
      resolutionRules: "Resolves Yes if Binance BTC/USDT trades at or above $150,000 at any point on any 1-minute candle.",
      closeTime: "2027-12-31T23:59:59Z",
    },
    specB: {
      venue: "limitless",
      question: "Bitcoin above $150,000 in 2027",
      resolutionRules: "Resolves Yes if Binance BTC/USDT official daily close closing price at expiration is at or above $150,000.",
      closeTime: "2027-12-31T23:59:59Z",
    },
    expectedVerdict: "DIVERGENCE_TRAP",
    expectedArbSafe: false,
  },
  {
    name: "DIVERGENCE_TRAP: inclusive >= vs strict > boundary inequality",
    specA: {
      venue: "polymarket",
      question: "Bitcoin at or above $100,000",
      resolutionRules: "Resolves Yes if Coinbase BTC-USD closing price is >= $100,000.",
      closeTime: "2027-12-31T23:59:59Z",
    },
    specB: {
      venue: "kalshi",
      question: "Bitcoin strictly above $100,000",
      resolutionRules: "Resolves Yes if Coinbase BTC-USD closing price is strictly greater than $100,000.",
      closeTime: "2027-12-31T23:59:59Z",
    },
    expectedVerdict: "DIVERGENCE_TRAP",
    expectedArbSafe: false,
  },
  {
    name: "DIVERGENCE_TRAP: UMA Optimistic Oracle vs CFTC Exchange without shared explicit source",
    specA: {
      venue: "polymarket",
      question: "Will OpenAI ship GPT-6 in 2027?",
      resolutionRules: "Resolved by UMA Optimistic Oracle based on public consensus.",
      closeTime: "2027-12-31T23:59:59Z",
    },
    specB: {
      venue: "kalshi",
      question: "OpenAI releases GPT-6 in 2027",
      resolutionRules: "Determined solely by Kalshi Exchange determination under CFTC DCM rules.",
      closeTime: "2027-12-31T23:59:59Z",
    },
    expectedVerdict: "DIVERGENCE_TRAP",
    expectedArbSafe: false,
  },
  {
    name: "DIVERGENCE_TRAP: void 50-50 split vs refund/void asymmetry",
    specA: {
      venue: "polymarket",
      question: "Will the Lakers beat the Celtics?",
      resolutionRules: "Settled via NBA.com official box score. If canceled, market resolves 50-50.",
      closeTime: "2027-06-20T04:00:00Z",
    },
    specB: {
      venue: "kalshi",
      question: "Lakers win vs Celtics",
      resolutionRules: "Settled via NBA.com official box score. If canceled, market is voided and refunded.",
      closeTime: "2027-06-20T04:00:00Z",
    },
    expectedVerdict: "DIVERGENCE_TRAP",
    expectedArbSafe: false,
  },
  {
    name: "DIVERGENCE_TRAP: Binance spot vs CF Benchmarks BRTI price feed mismatch",
    specA: {
      venue: "polymarket",
      question: "Bitcoin above $150,000 in 2027",
      resolutionRules: "Settled on Binance BTC/USDT closing price.",
      closeTime: "2027-12-31T23:59:59Z",
    },
    specB: {
      venue: "kalshi",
      question: "Bitcoin above $150,000 in 2027",
      resolutionRules: "Settled on CF Benchmarks BRTI closing price.",
      closeTime: "2027-12-31T23:59:59Z",
    },
    expectedVerdict: "DIVERGENCE_TRAP",
    expectedArbSafe: false,
  },
];

describe("eval: deterministic resolution-risk diff engine (100% accuracy target)", () => {
  test("classifies all 8 real-world settlement cases with 100% verdict accuracy", () => {
    let passed = 0;
    for (const tc of EVAL_CASES) {
      const res = diffResolutionRisk(tc.specA, tc.specB);
      expect(res.verdict, tc.name).toBe(tc.expectedVerdict);
      expect(res.arbSafe, tc.name).toBe(tc.expectedArbSafe);
      expect(res.canonicalEventId).toMatch(/^evt:/);
      expect(res.clauses.length).toBe(5);
      if (tc.expectedVerdict === "TIMING_GAP") {
        expect(res.cutoffDeltaHours).toBe(48);
      }
      passed += 1;
    }
    expect(passed).toBe(EVAL_CASES.length);
  });
});
