import { describe, expect, test } from "bun:test";
import { normalizeKalshiMarket, normalizeKalshiOrderbook } from "../../src/venues/kalshi.js";
import { buildSyntheticManifoldOrderbook, normalizeManifoldMarket } from "../../src/venues/manifold.js";
import { normalizePolymarketMarket, normalizePolymarketOrderbook } from "../../src/venues/polymarket.js";

describe("Polymarket normalizers", () => {
  test("normalizes Gamma market payload (lean vs detail)", () => {
    const lean = normalizePolymarketMarket(
      {
        id: "7488575",
        slug: "btc-150k-2027",
        question: "Will Bitcoin hit $150k in 2027?",
        outcomes: '["Yes", "No"]',
        outcomePrices: '["0.42", "0.58"]',
        clobTokenIds: '["111111111111111111111", "222222222222222222222"]',
        volume24hr: 125000,
        liquidityNum: 250000,
        bestBid: 0.41,
        bestAsk: 0.43,
        spread: 0.02,
        active: true,
        closed: false,
        description: "Long resolution text...",
      },
      false
    );
    expect(lean.resolutionRules).toBeUndefined();
    expect(lean.category).toBe("Crypto");
    expect(lean.spreadBps).toBe(200);
  });

  test("normalizes CLOB orderbook with microstructure metrics", () => {
    const book = normalizePolymarketOrderbook(
      {
        timestamp: "1798825493341",
        bids: [
          { price: "0.40", size: "100" },
          { price: "0.41", size: "200" },
        ],
        asks: [
          { price: "0.45", size: "300" },
          { price: "0.43", size: "100" },
        ],
      },
      "7488575",
      "111111111111111111111",
      "yes"
    );

    expect(book.bestBid).toBe(0.41);
    expect(book.bestAsk).toBe(0.43);
    expect(book.microstructure.bookType).toBe("clob");
    expect(book.microstructure.microprice).toBeGreaterThan(0.41);
    expect(book.microstructure.microprice).toBeLessThan(0.43);
  });
});

describe("Kalshi normalizers", () => {
  test("normalizes Kalshi Trade API v2 dollar-string market & orderbook_fp inversion", () => {
    const m = normalizeKalshiMarket(
      {
        ticker: "KXELONMARS-99",
        event_ticker: "KXELONMARS-99",
        title: "Will Elon Musk visit Mars in his lifetime?",
        status: "active",
        yes_bid_dollars: "0.1000",
        yes_ask_dollars: "0.1200",
        volume_24h_fp: "1450.50",
        open_interest_fp: "39954.72",
      },
      "Science and Technology"
    );
    expect(m.venue).toBe("kalshi");
    expect(m.venueMeta?.seriesTicker).toBe("KXELONMARS");

    const yesBook = normalizeKalshiOrderbook(
      {
        orderbook_fp: {
          yes_dollars: [["0.1000", "50.00"]],
          no_dollars: [["0.8800", "200.00"]],
        },
      },
      "KXELONMARS-99",
      "yes"
    );
    expect(yesBook.bestBid).toBe(0.1);
    expect(yesBook.bestAsk).toBe(0.12);
    expect(yesBook.microstructure.imbalanceRatio).not.toBeNull();
  });
});

describe("Manifold normalizers", () => {
  test("normalizes Manifold binary market and synthesizes CPMM orderbook", () => {
    const m = normalizeManifoldMarket({
      id: "abc123",
      slug: "will-ai-pass-benchmark",
      question: "Will AI pass frontier benchmark in 2027?",
      probability: 0.35,
      volume: 50000,
      volume24Hours: 1200,
      totalLiquidity: 4000,
      outcomeType: "BINARY",
      pool: { YES: 2000, NO: 1200 },
    });
    expect(m.venue).toBe("manifold");
    expect(m.category).toBe("Tech & AI");
    expect(m.outcomes[0]?.price).toBeCloseTo(0.35, 4);

    const book = buildSyntheticManifoldOrderbook(m, "yes");
    expect(book.microstructure.bookType).toBe("cpmm_synthetic");
    expect(book.bids.length).toBeGreaterThan(0);
    expect(book.asks.length).toBeGreaterThan(0);
  });
});
