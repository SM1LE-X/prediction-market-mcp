import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { computeExecutableEdge, quoteVenueFee } from "../lib/fees.js";
import { diffResolutionRisk, type ResolutionContractSpec } from "../lib/resolution-diff.js";
import {
  compareBinaryVenues,
  devigOdds,
  oddsToImpliedProbability,
  simulateOrderbookSweep,
  sizeKellyWithMonteCarlo,
  sizePortfolioKelly,
} from "../lib/quant.js";
import type { VenueService } from "../venues/index.js";

const VENUE_ENUM = z.enum(["polymarket", "kalshi", "limitless", "manifold"]);
const CURRENCY_ENUM = z.enum(["USD", "USDC", "MANA_PLAY_MONEY"]);
const ROLE_ENUM = z.enum(["real_money", "sentiment_signal"]);

const OutcomeSchema = z.object({
  name: z.string(),
  price: z.number(),
  cents: z.number(),
  americanOdds: z.number().nullable(),
  decimalOdds: z.number().nullable(),
  tokenId: z.string().optional(),
});

const MarketSchema = z.object({
  venue: VENUE_ENUM,
  currency: CURRENCY_ENUM,
  role: ROLE_ENUM,
  id: z.string(),
  slug: z.string(),
  question: z.string(),
  category: z.string(),
  status: z.enum(["open", "closed", "resolved", "suspended"]),
  outcomes: z.array(OutcomeSchema),
  spreadBps: z.number().nullable(),
  volume24h: z.number(),
  volumeTotal: z.number(),
  liquidity: z.number(),
  closeTime: z.string().nullable(),
  resolutionSource: z.string().nullable(),
  resolutionRules: z.string().nullable().optional(),
  url: z.string(),
  venueMeta: z.record(z.string(), z.unknown()).optional(),
});

const OrderbookLevelSchema = z.object({
  price: z.number(),
  size: z.number(),
  notionalUsd: z.number(),
  cumulativeUsd: z.number(),
});

const MicrostructureSchema = z.object({
  imbalanceRatio: z.number().nullable(),
  microprice: z.number().nullable(),
  effectiveSpread1kBps: z.number().nullable(),
  bookType: z.enum(["clob", "cpmm_synthetic"]),
});

const CrossVenueMatchSchema = z.object({
  canonicalEventId: z.string().optional(),
  confidence: z.number(),
  divergenceBps: z.number(),
  isRealMoneyArbCandidate: z.boolean(),
  matchReasons: z.array(z.string()),
  resolutionRiskWarning: z.string().optional(),
  marketA: z.object({
    venue: VENUE_ENUM,
    role: z.string(),
    id: z.string(),
    question: z.string(),
    yesPrice: z.number(),
    liquidity: z.number(),
  }),
  marketB: z.object({
    venue: VENUE_ENUM,
    role: z.string(),
    id: z.string(),
    question: z.string(),
    yesPrice: z.number(),
    liquidity: z.number(),
  }),
});

function okResult<T extends object>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data as Record<string, unknown>,
  };
}

function errResult(tool: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify({ error: message, tool }) }],
  };
}

export const TOOL_NAMES = [
  "search_markets",
  "get_market",
  "get_orderbook",
  "simulate_sweep",
  "fee_quote",
  "executable_edge",
  "match_market",
  "resolution_risk_diff",
  "smart_money_flow",
  "get_price_history",
  "scan_opportunities",
  "devig_odds",
  "compare_markets",
  "size_kelly",
] as const;

export function registerTools(server: McpServer, venues: VenueService): void {
  // 1. search_markets
  server.registerTool(
    "search_markets",
    {
      title: "Search Prediction Markets",
      description:
        "Live unified search across Polymarket, Kalshi, Limitless (real-money) and Manifold (play-money sentiment) with category/volume filters and lean payloads.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: z.enum(["all", "real_money", "polymarket", "kalshi", "limitless", "manifold"]).default("all"),
        query: z.string().optional(),
        category: z.string().optional(),
        minVolume24h: z.number().min(0).optional(),
        sort: z.enum(["volume24h", "liquidity", "spread", "closing_soon"]).default("volume24h"),
        limit: z.number().int().min(1).max(100).default(15),
      },
      outputSchema: {
        count: z.number(),
        venuesQueried: z.array(VENUE_ENUM),
        warnings: z.array(z.string()),
        markets: z.array(MarketSchema),
      },
    },
    async (args) => {
      try {
        return okResult(await venues.searchMarkets(args));
      } catch (err) {
        return errResult("search_markets", err);
      }
    }
  );

  // 2. get_market
  server.registerTool(
    "get_market",
    {
      title: "Get Market Detail",
      description:
        "Fetch full normalized live market metadata, odds, CLOB token IDs, currency/role, and full resolution rules for one contract.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM,
        id: z.string().min(1).describe("Polymarket id/slug, Kalshi ticker, Limitless slug, or Manifold id/slug"),
      },
      outputSchema: MarketSchema.shape,
    },
    async ({ venue, id }) => {
      try {
        return okResult(await venues.getMarket(venue, id));
      } catch (err) {
        return errResult("get_market", err);
      }
    }
  );

  // 3. get_orderbook
  server.registerTool(
    "get_orderbook",
    {
      title: "Get Live Orderbook & Microstructure",
      description:
        "Live L2 bids/asks, midpoint, spread (bps), cumulative USD depth, imbalance ratio, microprice, and $1k effective spread.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM,
        market_id: z.string().min(1),
        outcome: z.enum(["yes", "no"]).default("yes"),
        depth: z.number().int().min(1).max(50).default(15),
      },
      outputSchema: {
        venue: VENUE_ENUM,
        currency: CURRENCY_ENUM,
        role: ROLE_ENUM,
        marketId: z.string(),
        outcome: z.enum(["yes", "no"]),
        tokenId: z.string().optional(),
        timestamp: z.string(),
        bids: z.array(OrderbookLevelSchema),
        asks: z.array(OrderbookLevelSchema),
        bestBid: z.number().nullable(),
        bestAsk: z.number().nullable(),
        midpoint: z.number().nullable(),
        spreadBps: z.number().nullable(),
        totalBidDepthUsd: z.number(),
        totalAskDepthUsd: z.number(),
        microstructure: MicrostructureSchema,
        totalBidLevels: z.number(),
        totalAskLevels: z.number(),
      },
    },
    async ({ venue, market_id, outcome, depth }) => {
      try {
        const book = await venues.getOrderbook(venue, market_id, outcome);
        return okResult({
          ...book,
          bids: book.bids.slice(0, depth),
          asks: book.asks.slice(0, depth),
          totalBidLevels: book.bids.length,
          totalAskLevels: book.asks.length,
        });
      } catch (err) {
        return errResult("get_orderbook", err);
      }
    }
  );

  // 4. simulate_sweep
  server.registerTool(
    "simulate_sweep",
    {
      title: "Simulate Live Orderbook Sweep",
      description:
        "Sweeps live ask depth for a USD budget, returning exact VWAP fill price, price impact (bps), shares filled, max payout, and unfilled USD.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM,
        market_id: z.string().min(1),
        side: z.enum(["buy_yes", "buy_no"]),
        usd_size: z.number().positive().max(10_000_000),
      },
      outputSchema: {
        venue: VENUE_ENUM,
        marketId: z.string(),
        tokenId: z.string().optional(),
        side: z.enum(["buy_yes", "buy_no"]),
        bookSnapshot: z.object({
          timestamp: z.string(),
          bestBid: z.number().nullable(),
          bestAsk: z.number().nullable(),
          midpoint: z.number().nullable(),
          spreadBps: z.number().nullable(),
          totalAskDepthUsd: z.number(),
          microstructure: MicrostructureSchema,
        }),
        simulation: z.object({
          requestedUsd: z.number(),
          filledUsd: z.number(),
          unfilledUsd: z.number(),
          fullyFilled: z.boolean(),
          sharesFilled: z.number(),
          bestPrice: z.number().nullable(),
          worstFillPrice: z.number().nullable(),
          vwapPrice: z.number().nullable(),
          priceImpactBps: z.number().nullable(),
          maxPayoutUsd: z.number(),
          expectedProfitIfWinUsd: z.number(),
          levelsConsumed: z.number(),
          fills: z.array(z.object({ price: z.number(), sharesFilled: z.number(), usdSpent: z.number() })),
        }),
      },
    },
    async ({ venue, market_id, side, usd_size }) => {
      try {
        const outcome = side === "buy_yes" ? "yes" : "no";
        const book = await venues.getOrderbook(venue, market_id, outcome);
        const simulation = simulateOrderbookSweep(book.asks, usd_size);
        return okResult({
          venue,
          marketId: book.marketId,
          tokenId: book.tokenId,
          side,
          bookSnapshot: {
            timestamp: book.timestamp,
            bestBid: book.bestBid,
            bestAsk: book.bestAsk,
            midpoint: book.midpoint,
            spreadBps: book.spreadBps,
            totalAskDepthUsd: book.totalAskDepthUsd,
            microstructure: book.microstructure,
          },
          simulation,
        });
      } catch (err) {
        return errResult("simulate_sweep", err);
      }
    }
  );

  // 5. fee_quote (NEW v3)
  server.registerTool(
    "fee_quote",
    {
      title: "Quote Exact Venue Fee Curve",
      description:
        "Computes exact parabolic venue fees (Kalshi 0.07*N*P*(1-P) ceil-cent, Polymarket Nov 2026 category curve, Limitless CLOB curve, Manifold play-money flag) in USD, bps, and effective net price.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        venue: VENUE_ENUM,
        price: z.number().gt(0).lt(1),
        shares: z.number().positive().optional(),
        usd_notional: z.number().positive().optional(),
        category: z.string().optional().describe("Market category (affects Polymarket rate: Crypto=0.05, Sports/Finance=0.01, Politics=0)"),
        role: z.enum(["taker", "maker"]).default("taker"),
        rate_override: z.number().min(0).max(0.5).optional(),
      },
      outputSchema: {
        venue: VENUE_ENUM,
        currency: CURRENCY_ENUM,
        venueRole: ROLE_ENUM,
        feeRole: z.enum(["taker", "maker"]),
        category: z.string(),
        price: z.number(),
        shares: z.number(),
        grossNotionalUsd: z.number(),
        rateApplied: z.number(),
        formula: z.string(),
        feeUsd: z.number(),
        feeBps: z.number(),
        effectivePrice: z.number(),
        totalCostUsd: z.number(),
        warning: z.string().optional(),
      },
    },
    async (args) => {
      try {
        return okResult(
          quoteVenueFee({
            venue: args.venue,
            price: args.price,
            shares: args.shares,
            usdNotional: args.usd_notional,
            category: args.category,
            role: args.role,
            rateOverride: args.rate_override,
          })
        );
      } catch (err) {
        return errResult("fee_quote", err);
      }
    }
  );

  // 6. executable_edge (NEW v3)
  server.registerTool(
    "executable_edge",
    {
      title: "Evaluate Net Executable Edge (Book + Fees)",
      description:
        "Walks the live L2 orderbook and deducts the exact venue fee curve to return ONE verdict: executable (true/false), net edge (bps) after slippage+fees, maxExecutableUsd, and recommended Kelly stake.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM,
        market_id: z.string().min(1),
        side: z.enum(["buy_yes", "buy_no"]).default("buy_yes"),
        fair_probability: z.number().gt(0).lt(1),
        usd_size: z.number().positive().max(10_000_000),
        category: z.string().optional(),
        bankroll_usd: z.number().positive().default(10_000),
        kelly_multiplier: z.number().gt(0).lte(1).default(0.25),
        fee_rate_override: z.number().min(0).max(0.5).optional(),
      },
      outputSchema: {
        venue: VENUE_ENUM,
        currency: CURRENCY_ENUM,
        venueRole: ROLE_ENUM,
        marketId: z.string(),
        side: z.enum(["buy_yes", "buy_no"]),
        fairProbability: z.number(),
        requestedUsd: z.number(),
        executable: z.boolean(),
        verdict: z.string(),
        bestAsk: z.number().nullable(),
        vwapFill: z.number().nullable(),
        effectiveAllInPrice: z.number().nullable(),
        quotedEdgeBps: z.number().nullable(),
        slippageBps: z.number().nullable(),
        feeBps: z.number(),
        feeUsd: z.number(),
        netEdgeAfterFeesAndSlippageBps: z.number().nullable(),
        netEvPct: z.number().nullable(),
        sharesFilled: z.number(),
        unfilledUsd: z.number(),
        maxExecutableUsd: z.number(),
        recommendedKellyStakeUsd: z.number(),
      },
    },
    async (args) => {
      try {
        const outcome = args.side === "buy_yes" ? "yes" : "no";
        const [book, market] = await Promise.all([
          venues.getOrderbook(args.venue, args.market_id, outcome),
          args.category ? Promise.resolve(null) : venues.getMarket(args.venue, args.market_id).catch(() => null),
        ]);
        const result = computeExecutableEdge({
          venue: args.venue,
          marketId: book.marketId,
          category: args.category ?? market?.category,
          side: args.side,
          asks: book.asks,
          fairProbability: args.fair_probability,
          usdSize: args.usd_size,
          bankrollUsd: args.bankroll_usd,
          kellyMultiplier: args.kelly_multiplier,
          feeRateOverride: args.fee_rate_override,
        });
        return okResult(result);
      } catch (err) {
        return errResult("executable_edge", err);
      }
    }
  );

  // 7. match_market (NEW v3)
  server.registerTool(
    "match_market",
    {
      title: "Match Contract Across Venues",
      description:
        "Entity-, threshold-, date-, and polarity-aware cross-venue contract matcher across Polymarket, Kalshi, Limitless, and Manifold with confidence score and resolution-risk warnings.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM,
        id: z.string().min(1),
        include_sentiment: z.boolean().default(true).describe("Include play-money Manifold as a sentiment counterpart"),
        limit: z.number().int().min(1).max(15).default(5),
      },
      outputSchema: {
        canonicalEventId: z.string(),
        source: MarketSchema,
        matches: z.array(CrossVenueMatchSchema),
      },
    },
    async ({ venue, id, include_sentiment, limit }) => {
      try {
        return okResult(await venues.matchMarket({ venue, id, includeSentiment: include_sentiment, limit }));
      } catch (err) {
        return errResult("match_market", err);
      }
    }
  );

  // 8. smart_money_flow (NEW v3)
  server.registerTool(
    "smart_money_flow",
    {
      title: "Polymarket Whale & Smart-Money Flow",
      description:
        "Queries live Polymarket Data API v2 (/v2/trades & /v2/holders) to return large recent trades, YES vs NO net whale flow direction, and top holder concentration.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        market_id: z.string().min(1).describe("Polymarket numeric market id or slug"),
        min_trade_usd: z.number().min(1).default(250).describe("Minimum USD notional to classify as a large trade"),
      },
      outputSchema: {
        venue: z.literal("polymarket"),
        marketId: z.string(),
        conditionId: z.string(),
        question: z.string(),
        recentTradeCount: z.number(),
        largeTradeThresholdUsd: z.number(),
        largeTrades: z.array(
          z.object({
            wallet: z.string(),
            side: z.string(),
            outcome: z.string(),
            price: z.number(),
            sizeShares: z.number(),
            notionalUsd: z.number(),
            timestamp: z.string(),
          })
        ),
        netFlowDirection: z.enum(["bullish_yes", "bearish_no", "balanced"]),
        yesBuyVolumeUsd: z.number(),
        noBuyVolumeUsd: z.number(),
        topHolders: z.array(
          z.object({
            outcomeIndex: z.number(),
            tokenId: z.string(),
            topHolderSharePct: z.number().nullable(),
            holders: z.array(
              z.object({
                wallet: z.string(),
                name: z.string().nullable(),
                amountShares: z.number(),
              })
            ),
          })
        ),
      },
    },
    async ({ market_id, min_trade_usd }) => {
      try {
        return okResult(await venues.getSmartMoneyFlow(market_id, min_trade_usd));
      } catch (err) {
        return errResult("smart_money_flow", err);
      }
    }
  );

  // 9. get_price_history
  server.registerTool(
    "get_price_history",
    {
      title: "Get Live Price History & Steam",
      description:
        "Historical price trajectory from Polymarket Data API v2, Kalshi candlesticks, or Manifold bets with 1h/24h deltas (bps), realized volatility, and steamFlag.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM,
        market_id: z.string().min(1),
        interval: z.enum(["6h", "1d", "1w", "1m"]).default("1d"),
        outcome: z.enum(["yes", "no"]).default("yes"),
      },
      outputSchema: {
        venue: VENUE_ENUM,
        marketId: z.string(),
        tokenId: z.string().optional(),
        interval: z.string(),
        pointCount: z.number(),
        latestPrice: z.number().nullable(),
        high: z.number().nullable(),
        low: z.number().nullable(),
        delta1hBps: z.number().nullable(),
        delta24hBps: z.number().nullable(),
        realizedVolBps: z.number().nullable(),
        steamFlag: z.enum(["bullish_steam", "bearish_steam", "stable"]),
        points: z.array(z.object({ timestamp: z.string(), price: z.number() })),
      },
    },
    async ({ venue, market_id, interval, outcome }) => {
      try {
        return okResult(await venues.getPriceHistory(venue, market_id, interval, outcome));
      } catch (err) {
        return errResult("get_price_history", err);
      }
    }
  );

  // 10. scan_opportunities
  server.registerTool(
    "scan_opportunities",
    {
      title: "Scan Multi-Venue Opportunities",
      description:
        "Scans Polymarket, Kalshi, Limitless & Manifold for tightest real-money spreads, Polymarket negRisk Dutch-book anomalies, entity-verified cross-venue divergences, and market-making candidates.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        min_volume_24h: z.number().min(0).default(1000),
        min_divergence_bps: z.number().int().min(25).max(5000).default(150),
        include_sentiment: z.boolean().default(true),
        limit: z.number().int().min(1).max(25).default(6),
      },
      outputSchema: {
        scannedAt: z.string(),
        marketsScanned: z.number(),
        realMoneyVenues: z.array(VENUE_ENUM),
        sentimentVenues: z.array(VENUE_ENUM),
        warnings: z.array(z.string()),
        tightestSpreads: z.array(
          z.object({
            venue: VENUE_ENUM,
            currency: z.string(),
            id: z.string(),
            question: z.string(),
            yesPrice: z.number(),
            spreadBps: z.number(),
            volume24h: z.number(),
            liquidity: z.number(),
          })
        ),
        dutchBookAnomalies: z.array(
          z.object({
            eventSlug: z.string(),
            title: z.string(),
            outcomeCount: z.number(),
            sumYesPrices: z.number(),
            deviationBps: z.number(),
            type: z.enum(["underround_arb", "overround_vig"]),
            volume24h: z.number(),
            url: z.string(),
          })
        ),
        crossVenueDivergences: z.array(CrossVenueMatchSchema),
        marketMakingCandidates: z.array(
          z.object({
            venue: VENUE_ENUM,
            currency: z.string(),
            id: z.string(),
            question: z.string(),
            yesPrice: z.number(),
            spreadBps: z.number(),
            volume24h: z.number(),
            liquidity: z.number(),
          })
        ),
      },
    },
    async ({ min_volume_24h, min_divergence_bps, include_sentiment, limit }) => {
      try {
        return okResult(
          await venues.scanOpportunities({
            minVolume24h: min_volume_24h,
            minDivergenceBps: min_divergence_bps,
            includeSentiment: include_sentiment,
            limit,
          })
        );
      } catch (err) {
        return errResult("scan_opportunities", err);
      }
    }
  );

  // 11. devig_odds
  server.registerTool(
    "devig_odds",
    {
      title: "De-Vig Sportsbook or Market Odds",
      description:
        "Strips bookmaker hold from 2-way or multi-way odds (American/Decimal/Implied) using Power (Shin-equivalent) and Proportional methods, with optional EV% & edge bps.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        odds: z.array(z.number()).min(2).max(20),
        format: z.enum(["american", "decimal", "implied"]),
        labels: z.array(z.string()).optional(),
        target_market_price: z.number().gt(0).lt(1).optional(),
        target_outcome_index: z.number().int().min(0).default(0),
      },
      outputSchema: {
        methodNote: z.string(),
        overround: z.number(),
        holdPct: z.number(),
        outcomes: z.array(
          z.object({
            label: z.string(),
            rawImplied: z.number(),
            proportionalFairProb: z.number(),
            powerFairProb: z.number(),
            fairAmericanOdds: z.number().nullable(),
            fairDecimalOdds: z.number().nullable(),
          })
        ),
        edgeAnalysis: z
          .object({
            targetOutcome: z.string(),
            marketPrice: z.number(),
            fairProbPower: z.number(),
            fairProbProportional: z.number(),
            edgeBpsPower: z.number(),
            evPctPower: z.number(),
            edgeBpsProportional: z.number(),
            evPctProportional: z.number(),
          })
          .optional(),
      },
    },
    async ({ odds, format, labels, target_market_price, target_outcome_index }) => {
      try {
        return okResult(
          devigOdds({
            odds,
            format,
            labels,
            targetMarketPrice: target_market_price,
            targetOutcomeIndex: target_outcome_index,
          })
        );
      } catch (err) {
        return errResult("devig_odds", err);
      }
    }
  );

  // 12. compare_markets
  server.registerTool(
    "compare_markets",
    {
      title: "Compare Cross-Venue Markets & Arbitrage",
      description:
        "Compares Venue A against Venue B or a two-way sportsbook line, auto-applying exact venue fee curves (or custom bps), detecting guaranteed arb, net ROI%, and USD hedge splits.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        venue_a_name: z.string().default("Polymarket"),
        venue_a_id: VENUE_ENUM.optional().describe("Optional venue id to auto-apply real parabolic fee curve"),
        venue_a_category: z.string().optional(),
        venue_a_yes: z.number().gt(0).lt(1),
        venue_a_no: z.number().gt(0).lt(1).optional(),
        venue_a_fee_bps: z.number().min(0).max(2000).optional(),
        venue_b_name: z.string().optional(),
        venue_b_id: VENUE_ENUM.optional().describe("Optional venue id to auto-apply real parabolic fee curve"),
        venue_b_category: z.string().optional(),
        venue_b_yes: z.number().gt(0).lt(1).optional(),
        venue_b_no: z.number().gt(0).lt(1).optional(),
        venue_b_fee_bps: z.number().min(0).max(2000).optional(),
        sportsbook_odds: z.tuple([z.number(), z.number()]).optional(),
        sportsbook_format: z.enum(["american", "decimal", "implied"]).default("american"),
        total_stake_usd: z.number().positive().default(1000),
      },
      outputSchema: {
        hasArbitrage: z.boolean(),
        bestStrategy: z.object({
          description: z.string(),
          combinedEffectiveImplied: z.number(),
          grossRoiPct: z.number(),
          netRoiPct: z.number(),
          guaranteedPayoutUsd: z.number(),
          guaranteedProfitUsd: z.number(),
          legs: z.array(
            z.object({
              venue: z.string(),
              side: z.enum(["YES", "NO"]),
              rawPrice: z.number(),
              feeBps: z.number(),
              effectivePrice: z.number(),
              stakeUsd: z.number(),
              shares: z.number(),
            })
          ),
        }),
        allStrategies: z.array(
          z.object({
            description: z.string(),
            combinedEffectiveImplied: z.number(),
            netRoiPct: z.number(),
            hasArbitrage: z.boolean(),
          })
        ),
        edgeVsCounterparty: z
          .object({
            venueAPriceYes: z.number(),
            counterpartyFairYes: z.number(),
            edgeBps: z.number(),
            evPct: z.number(),
          })
          .optional(),
        sportsbookDevig: z.record(z.string(), z.unknown()).optional(),
      },
    },
    async (args) => {
      try {
        if (args.venue_a_id === "manifold" || args.venue_b_id === "manifold") {
          throw new Error("Manifold uses play-money Mana (MANA_PLAY_MONEY) and cannot be used for real-money arbitrage.");
        }
        const venueANo = args.venue_a_no ?? 1 - args.venue_a_yes;
        const venueBName = args.venue_b_name ?? (args.sportsbook_odds ? "Sportsbook" : "Kalshi");
        let venueBYes: number;
        let venueBNo: number;
        let counterpartyFairYes: number | undefined;
        let sportsbookDevig: ReturnType<typeof devigOdds> | undefined;

        if (args.sportsbook_odds) {
          venueBYes = oddsToImpliedProbability(args.sportsbook_odds[0], args.sportsbook_format);
          venueBNo = oddsToImpliedProbability(args.sportsbook_odds[1], args.sportsbook_format);
          sportsbookDevig = devigOdds({
            odds: [args.sportsbook_odds[0], args.sportsbook_odds[1]],
            format: args.sportsbook_format,
            labels: ["YES / Side A", "NO / Side B"],
          });
          counterpartyFairYes = sportsbookDevig.outcomes[0]?.powerFairProb;
        } else if (args.venue_b_yes !== undefined) {
          venueBYes = args.venue_b_yes;
          venueBNo = args.venue_b_no ?? 1 - args.venue_b_yes;
          counterpartyFairYes = venueBYes;
        } else {
          throw new Error("Provide either venue_b_yes or sportsbook_odds.");
        }

        const feeABps =
          args.venue_a_fee_bps ??
          (args.venue_a_id
            ? quoteVenueFee({ venue: args.venue_a_id, price: args.venue_a_yes, usdNotional: args.total_stake_usd / 2, category: args.venue_a_category }).feeBps
            : 0);
        const feeBBps =
          args.venue_b_fee_bps ??
          (args.venue_b_id
            ? quoteVenueFee({ venue: args.venue_b_id, price: venueBNo, usdNotional: args.total_stake_usd / 2, category: args.venue_b_category }).feeBps
            : 0);

        const comparison = compareBinaryVenues({
          venueAName: args.venue_a_name,
          venueAYes: args.venue_a_yes,
          venueANo,
          venueAFeeBps: feeABps,
          venueBName,
          venueBYes,
          venueBNo,
          venueBFeeBps: feeBBps,
          totalStakeUsd: args.total_stake_usd,
          counterpartyFairYes,
        });

        return okResult({
          ...comparison,
          ...(sportsbookDevig ? { sportsbookDevig: sportsbookDevig as unknown as Record<string, unknown> } : {}),
        });
      } catch (err) {
        return errResult("compare_markets", err);
      }
    }
  );

  // 13. size_kelly
  server.registerTool(
    "size_kelly",
    {
      title: "Fractional & Correlated Portfolio Kelly",
      description:
        "Sizes a single bet with seeded Monte Carlo risk percentiles OR a correlated multi-bet portfolio (pass bets[] + correlation + max_total_exposure_pct).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        bankroll_usd: z.number().positive(),
        fair_probability: z.number().gt(0).lt(1).optional(),
        market_price: z.number().gt(0).lt(1).optional(),
        odds: z.number().optional(),
        odds_format: z.enum(["american", "decimal", "implied"]).default("american"),
        bets: z
          .array(
            z.object({
              label: z.string().min(1),
              fair_probability: z.number().gt(0).lt(1),
              market_price: z.number().gt(0).lt(1),
            })
          )
          .min(1)
          .max(20)
          .optional(),
        correlation: z.number().min(0).lt(0.99).default(0),
        max_total_exposure_pct: z.number().gt(0).lte(100).default(35),
        kelly_fraction: z.enum(["quarter", "half", "full"]).default("quarter"),
        kelly_multiplier: z.number().gt(0).lte(2).optional(),
        bets_per_path: z.number().int().min(1).max(2000).default(100),
        paths: z.number().int().min(50).max(5000).default(500),
        seed: z.number().int().default(42),
      },
      outputSchema: {
        mode: z.enum(["single", "portfolio"]),
        bankrollUsd: z.number(),
        kellyMultiplier: z.number(),
        recommendedStakeUsd: z.number().optional(),
        recommendedStakePct: z.number().optional(),
        fullKellyFraction: z.number().optional(),
        appliedFraction: z.number().optional(),
        expectedLogGrowthPerBet: z.number().optional(),
        edgeBps: z.number().optional(),
        evPct: z.number().optional(),
        monteCarlo: z
          .object({
            paths: z.number(),
            betsPerPath: z.number(),
            seed: z.number(),
            p10FinalBankrollUsd: z.number(),
            p50FinalBankrollUsd: z.number(),
            p90FinalBankrollUsd: z.number(),
            probabilityOfProfitPct: z.number(),
            p95MaxDrawdownPct: z.number(),
          })
          .optional(),
        pairwiseCorrelation: z.number().optional(),
        maxTotalExposurePct: z.number().optional(),
        totalAllocatedPct: z.number().optional(),
        totalAllocatedUsd: z.number().optional(),
        exposureCapped: z.boolean().optional(),
        allocations: z
          .array(
            z.object({
              label: z.string(),
              fairProbability: z.number(),
              marketPrice: z.number(),
              edgeBps: z.number(),
              evPct: z.number(),
              standaloneFullKellyPct: z.number(),
              adjustedAllocationPct: z.number(),
              recommendedStakeUsd: z.number(),
            })
          )
          .optional(),
      },
    },
    async (args) => {
      try {
        const presetMap = { quarter: 0.25, half: 0.5, full: 1.0 } as const;
        const multiplier = args.kelly_multiplier ?? presetMap[args.kelly_fraction];

        if (args.bets && args.bets.length > 0) {
          return okResult(
            sizePortfolioKelly({
              bankrollUsd: args.bankroll_usd,
              bets: args.bets.map((b) => ({
                label: b.label,
                fairProbability: b.fair_probability,
                marketPrice: b.market_price,
              })),
              kellyMultiplier: multiplier,
              correlation: args.correlation,
              maxTotalExposurePct: args.max_total_exposure_pct,
            })
          );
        }

        if (args.fair_probability === undefined) {
          throw new Error("Provide either fair_probability (single-bet mode) or bets[] (portfolio mode).");
        }
        const marketPrice =
          args.market_price !== undefined
            ? args.market_price
            : args.odds !== undefined
              ? oddsToImpliedProbability(args.odds, args.odds_format)
              : (() => {
                  throw new Error("Provide either market_price (0..1) or odds + odds_format.");
                })();

        const single = sizeKellyWithMonteCarlo({
          bankrollUsd: args.bankroll_usd,
          fairProbability: args.fair_probability,
          marketPrice,
          kellyMultiplier: multiplier,
          betsPerPath: args.bets_per_path,
          paths: args.paths,
          seed: args.seed,
        });

        return okResult({ mode: "single" as const, ...single });
      } catch (err) {
        return errResult("size_kelly", err);
      }
    }
  );

  // 14. resolution_risk_diff (NEW v3.1)
  const ContractRefOrSpecSchema = z.object({
    venue: VENUE_ENUM,
    market_id: z.string().min(1).optional().describe("Live market id/slug/ticker to fetch rules from venue"),
    id: z.string().min(1).optional().describe("Alias for market_id"),
    question: z.string().optional().describe("Offline contract question (optional if market_id/id is provided)"),
    category: z.string().optional(),
    resolution_rules: z.string().optional(),
    resolution_source: z.string().optional(),
    close_time: z.string().optional().describe("ISO-8601 close/expiry timestamp"),
  });

  server.registerTool(
    "resolution_risk_diff",
    {
      title: "Cross-Venue Resolution-Risk Diff",
      description:
        "Audits settlement authority, primary data source, cutoff delta, trigger/boundary semantics, and void rules across two contracts; returns IDENTICAL, TIMING_GAP, or DIVERGENCE_TRAP.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        market_a: ContractRefOrSpecSchema,
        market_b: ContractRefOrSpecSchema,
      },
      outputSchema: {
        verdict: z.enum(["IDENTICAL", "TIMING_GAP", "DIVERGENCE_TRAP"]),
        arbSafe: z.boolean(),
        riskScore: z.number(),
        canonicalEventId: z.string(),
        canonicalEventIdB: z.string(),
        sameCanonicalEvent: z.boolean(),
        cutoffDeltaHours: z.number().nullable(),
        clauses: z.array(
          z.object({
            dimension: z.enum(["oracle", "primary_source", "cutoff", "trigger_boundary", "void_tie_handling"]),
            venueA: z.string(),
            venueB: z.string(),
            status: z.enum(["match", "warning", "conflict"]),
            detail: z.string(),
          })
        ),
        summary: z.string(),
      },
    },
    async ({ market_a, market_b }) => {
      try {
        const resolveSpec = async (ref: z.infer<typeof ContractRefOrSpecSchema>): Promise<ResolutionContractSpec> => {
          const liveId = ref.market_id ?? ref.id;
          if (liveId && !ref.question) {
            const live = await venues.getMarket(ref.venue, liveId);
            return {
              venue: live.venue,
              marketId: live.id,
              question: live.question,
              category: live.category,
              resolutionRules: ref.resolution_rules ?? live.resolutionRules,
              resolutionSource: ref.resolution_source ?? live.resolutionSource,
              closeTime: ref.close_time ?? live.closeTime,
            };
          }
          if (!ref.question) {
            throw new Error("Provide either market_id (live fetch) or question (offline spec) for both markets.");
          }
          return {
            venue: ref.venue,
            marketId: liveId,
            question: ref.question,
            category: ref.category,
            resolutionRules: ref.resolution_rules,
            resolutionSource: ref.resolution_source,
            closeTime: ref.close_time,
          };
        };

        const [specA, specB] = await Promise.all([resolveSpec(market_a), resolveSpec(market_b)]);
        return okResult(diffResolutionRisk(specA, specB));
      } catch (err) {
        return errResult("resolution_risk_diff", err);
      }
    }
  );
}
