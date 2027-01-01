import { describe, expect, test } from "bun:test";
import { normalizeKalshiMarket, normalizeKalshiOrderbook } from "../../src/venues/kalshi.js";
import { normalizePolymarketMarket, normalizePolymarketOrderbook } from "../../src/venues/polymarket.js";

describe("Polymarket normalizers", () => {
  test("normalizes Gamma market payload", () => {
    const m = normalizePolymarketMarket({
      id: "7488575",
      slug: "btc-150k-2027",
      question: "Will Bitcoin hit $150k in 2027?",
      outcomes: '["Yes", "No"]',
      outcomePrices: '["0.42", "0.58"]',
      clobTokenIds: '["111111111111111111111", "222222222222222222222"]',
      volume24hr: 125000,
      volumeNum: 900000,
      liquidityNum: 250000,
      bestBid: 0.41,
      bestAsk: 0.43,
      spread: 0.02,
      active: true,
      closed: false,
      endDate: "2027-12-31T23:59:00Z",
    });

    expect(m.venue).toBe("polymarket");
    expect(m.category).toBe("Crypto");
    expect(m.outcomes[0]?.price).toBeCloseTo(0.42, 5);
    expect(m.outcomes[0]?.tokenId).toBe("111111111111111111111");
    expect(m.spreadBps).toBe(200);
    expect(m.status).toBe("open");
  });

  test("normalizes CLOB orderbook with sorted levels and cumulative USD", () => {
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
    expect(book.midpoint).toBe(0.42);
    expect(book.spreadBps).toBe(200);
    expect(book.asks[0]?.notionalUsd).toBe(43);
    expect(book.asks[1]?.cumulativeUsd).toBe(178);
  });
});

describe("Kalshi normalizers", () => {
  test("normalizes Kalshi Trade API v2 dollar-string market", () => {
    const m = normalizeKalshiMarket(
      {
        ticker: "KXELONMARS-99",
        event_ticker: "KXELONMARS-99",
        title: "Will Elon Musk visit Mars in his lifetime?",
        status: "active",
        yes_bid_dollars: "0.1000",
        yes_ask_dollars: "0.1200",
        no_bid_dollars: "0.8800",
        no_ask_dollars: "0.9000",
        volume_24h_fp: "1450.50",
        open_interest_fp: "39954.72",
        close_time: "2099-08-01T04:59:00Z",
        rules_primary: "Resolves Yes if Elon Musk lands on Mars.",
      },
      "Science and Technology"
    );

    expect(m.venue).toBe("kalshi");
    expect(m.id).toBe("KXELONMARS-99");
    expect(m.category).toBe("Science and Technology");
    expect(m.outcomes[0]?.price).toBeCloseTo(0.11, 5);
    expect(m.outcomes[1]?.price).toBeCloseTo(0.89, 5);
    expect(m.spreadBps).toBe(200);
    expect(m.liquidity).toBeCloseTo(39954.72, 2);
  });

  test("normalizes Kalshi orderbook_fp by inverting NO bids into YES asks", () => {
    const yesBook = normalizeKalshiOrderbook(
      {
        orderbook_fp: {
          yes_dollars: [
            ["0.0800", "100.00"],
            ["0.1000", "50.00"],
          ],
          no_dollars: [
            ["0.8800", "200.00"], // => YES ask at 0.12
            ["0.8500", "100.00"], // => YES ask at 0.15
          ],
        },
      },
      "KXELONMARS-99",
      "yes"
    );

    expect(yesBook.bestBid).toBe(0.1);
    expect(yesBook.bestAsk).toBe(0.12);
    expect(yesBook.spreadBps).toBe(200);
    expect(yesBook.asks[0]?.size).toBe(200);
    expect(yesBook.asks[1]?.price).toBe(0.15);
  });
});
