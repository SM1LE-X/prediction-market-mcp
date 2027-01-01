import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  compareBinaryVenues,
  devigOdds,
  oddsToImpliedProbability,
  simulateOrderbookSweep,
  sizeKellyWithMonteCarlo,
} from "../lib/quant.js";
import type { VenueService } from "../venues/index.js";

function okJson(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errResult(tool: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message, tool }, null, 2),
      },
    ],
  };
}

export function registerTools(server: McpServer, venues: VenueService): void {
  // 1. search_markets
  server.registerTool(
    "search_markets",
    {
      title: "Search Prediction Markets",
      description:
        "Unified live search across Polymarket and Kalshi active markets with filtering by query, category, minimum 24h volume, and sorting.",
      inputSchema: {
        venue: z.enum(["all", "polymarket", "kalshi"]).default("all").describe("Venue scope to query"),
        query: z.string().optional().describe("Keyword search across market question, slug, ticker, and category"),
        category: z.string().optional().describe("Filter by category substring (e.g. Sports, Crypto, Politics)"),
        minVolume24h: z.number().min(0).optional().describe("Minimum 24-hour volume in USD"),
        sort: z
          .enum(["volume24h", "liquidity", "spread", "closing_soon"])
          .default("volume24h")
          .describe("Result ordering"),
        limit: z.number().int().min(1).max(100).default(20).describe("Maximum markets to return (1-100)"),
      },
    },
    async (args) => {
      try {
        const result = await venues.searchMarkets(args);
        return okJson(result);
      } catch (err) {
        return errResult("search_markets", err);
      }
    }
  );

  // 2. get_market
  server.registerTool(
    "get_market",
    {
      title: "Get Single Market Details",
      description:
        "Fetch detailed live market metadata for a single Polymarket (numeric id or slug) or Kalshi (ticker) market, including outcomes, implied probabilities, American/Decimal odds, resolution rules, and CLOB token IDs.",
      inputSchema: {
        venue: z.enum(["polymarket", "kalshi"]).describe("Target prediction market venue"),
        id: z.string().min(1).describe("Polymarket market id/slug or Kalshi market ticker (e.g. KXELONMARS-99)"),
      },
    },
    async ({ venue, id }) => {
      try {
        const market = await venues.getMarket(venue, id);
        return okJson(market);
      } catch (err) {
        return errResult("get_market", err);
      }
    }
  );

  // 3. get_orderbook
  server.registerTool(
    "get_orderbook",
    {
      title: "Get Live Orderbook Depth",
      description:
        "Fetch the live CLOB orderbook depth ladder for a Polymarket token_id/market or Kalshi ticker, returning sorted bids/asks, best bid/ask, midpoint, spread in bps, and cumulative USD depth.",
      inputSchema: {
        venue: z.enum(["polymarket", "kalshi"]).describe("Target prediction market venue"),
        market_id: z
          .string()
          .min(1)
          .describe("Polymarket CLOB token_id, numeric market id, or slug; or Kalshi ticker"),
        outcome: z.enum(["yes", "no"]).default("yes").describe("Which binary outcome side to inspect"),
        depth: z.number().int().min(1).max(100).default(25).describe("Maximum price levels per side to return"),
      },
    },
    async ({ venue, market_id, outcome, depth }) => {
      try {
        const book = await venues.getOrderbook(venue, market_id, outcome);
        return okJson({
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
        "Sweeps the real live ask orderbook for a Polymarket or Kalshi contract with a given USD notional budget and returns exact VWAP fill price, price impact (bps), shares filled, max payout, and any unfilled USD.",
      inputSchema: {
        venue: z.enum(["polymarket", "kalshi"]).describe("Target prediction market venue"),
        market_id: z
          .string()
          .min(1)
          .describe("Polymarket CLOB token_id, market id, or slug; or Kalshi ticker"),
        side: z.enum(["buy_yes", "buy_no"]).describe("Side to buy by sweeping resting ask liquidity"),
        usd_size: z.number().positive().max(10_000_000).describe("Order size in USD to simulate sweeping"),
      },
    },
    async ({ venue, market_id, side, usd_size }) => {
      try {
        const outcome = side === "buy_yes" ? "yes" : "no";
        const book = await venues.getOrderbook(venue, market_id, outcome);
        const simulation = simulateOrderbookSweep(book.asks, usd_size);
        return okJson({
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
          },
          simulation,
        });
      } catch (err) {
        return errResult("simulate_sweep", err);
      }
    }
  );

  // 5. devig_odds
  server.registerTool(
    "devig_odds",
    {
      title: "De-Vig Sportsbook or Market Odds",
      description:
        "Strips bookmaker hold (vig) from two-way or multi-way odds in American, Decimal, or Implied format using both Power (Shin-equivalent) and Proportional de-vig methods, and optionally computes EV% and edge in bps against a target prediction-market price.",
      inputSchema: {
        odds: z.array(z.number()).min(2).max(20).describe("Array of outcome odds (2 or more outcomes)"),
        format: z.enum(["american", "decimal", "implied"]).describe("Input odds format"),
        labels: z.array(z.string()).optional().describe("Optional human-readable labels for each outcome"),
        target_market_price: z
          .number()
          .gt(0)
          .lt(1)
          .optional()
          .describe("Optional target prediction-market price in (0, 1) to evaluate EV% and edge in bps"),
        target_outcome_index: z
          .number()
          .int()
          .min(0)
          .default(0)
          .describe("Index of the outcome in odds[] corresponding to target_market_price"),
      },
    },
    async ({ odds, format, labels, target_market_price, target_outcome_index }) => {
      try {
        const result = devigOdds({
          odds,
          format,
          labels,
          targetMarketPrice: target_market_price,
          targetOutcomeIndex: target_outcome_index,
        });
        return okJson(result);
      } catch (err) {
        return errResult("devig_odds", err);
      }
    }
  );

  // 6. compare_markets
  server.registerTool(
    "compare_markets",
    {
      title: "Compare Cross-Venue Markets & Arbitrage",
      description:
        "Compares a binary prediction market (Venue A) against either a second prediction market (Venue B) or a two-way sportsbook line, detecting guaranteed arbitrage (combined effective implied < 1), net ROI% after fees, exact USD hedge splits, and fair-value edge.",
      inputSchema: {
        venue_a_name: z.string().default("Polymarket").describe("Name of Venue A"),
        venue_a_yes: z.number().gt(0).lt(1).describe("Venue A YES ask price in (0, 1)"),
        venue_a_no: z
          .number()
          .gt(0)
          .lt(1)
          .optional()
          .describe("Venue A NO ask price in (0, 1); defaults to 1 - venue_a_yes"),
        venue_a_fee_bps: z.number().min(0).max(2000).default(0).describe("Venue A taker fee in basis points"),
        venue_b_name: z.string().optional().describe("Name of Venue B or Sportsbook"),
        venue_b_yes: z
          .number()
          .gt(0)
          .lt(1)
          .optional()
          .describe("Venue B YES ask price in (0, 1) (use this OR sportsbook_odds)"),
        venue_b_no: z
          .number()
          .gt(0)
          .lt(1)
          .optional()
          .describe("Venue B NO ask price in (0, 1); defaults to 1 - venue_b_yes when venue_b_yes is provided"),
        venue_b_fee_bps: z.number().min(0).max(2000).default(0).describe("Venue B fee in basis points"),
        sportsbook_odds: z
          .tuple([z.number(), z.number()])
          .optional()
          .describe("Two-way sportsbook odds [YES/SideA, NO/SideB] instead of venue_b_yes/venue_b_no"),
        sportsbook_format: z
          .enum(["american", "decimal", "implied"])
          .default("american")
          .describe("Format of sportsbook_odds"),
        total_stake_usd: z.number().positive().default(1000).describe("Total combined stake in USD to split"),
      },
    },
    async (args) => {
      try {
        const venueANo = args.venue_a_no ?? 1 - args.venue_a_yes;
        let venueBName = args.venue_b_name ?? (args.sportsbook_odds ? "Sportsbook" : "Kalshi");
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
          throw new Error("Provide either venue_b_yes (for another prediction market) or sportsbook_odds (for a sportsbook line).");
        }

        const comparison = compareBinaryVenues({
          venueAName: args.venue_a_name,
          venueAYes: args.venue_a_yes,
          venueANo,
          venueAFeeBps: args.venue_a_fee_bps,
          venueBName,
          venueBYes,
          venueBNo,
          venueBFeeBps: args.venue_b_fee_bps,
          totalStakeUsd: args.total_stake_usd,
          counterpartyFairYes,
        });

        return okJson({
          ...comparison,
          ...(sportsbookDevig ? { sportsbookDevig } : {}),
        });
      } catch (err) {
        return errResult("compare_markets", err);
      }
    }
  );

  // 7. size_kelly
  server.registerTool(
    "size_kelly",
    {
      title: "Fractional Kelly Sizing & Monte Carlo Simulator",
      description:
        "Computes exact fractional Kelly stake ($ and %), expected log growth, and runs a deterministic seeded Monte Carlo bankroll simulation returning 10th/50th/90th percentile outcomes, probability of profit, and 95th-percentile max drawdown.",
      inputSchema: {
        bankroll_usd: z.number().positive().describe("Current bankroll in USD"),
        fair_probability: z.number().gt(0).lt(1).describe("Estimated true win probability in (0, 1)"),
        market_price: z
          .number()
          .gt(0)
          .lt(1)
          .optional()
          .describe("Contract price in (0, 1); provide this OR odds + odds_format"),
        odds: z.number().optional().describe("Alternative to market_price: market odds in odds_format"),
        odds_format: z.enum(["american", "decimal", "implied"]).default("american").describe("Format of odds"),
        kelly_fraction: z
          .enum(["quarter", "half", "full"])
          .default("quarter")
          .describe("Preset Kelly fraction (ignored if kelly_multiplier is provided)"),
        kelly_multiplier: z
          .number()
          .gt(0)
          .lte(2)
          .optional()
          .describe("Optional custom Kelly multiplier (e.g. 0.25, 0.5, 1.0)"),
        bets_per_path: z.number().int().min(1).max(2000).default(100).describe("Number of sequential bets per Monte Carlo path"),
        paths: z.number().int().min(50).max(5000).default(500).describe("Number of Monte Carlo simulation paths"),
        seed: z.number().int().default(42).describe("Deterministic PRNG seed"),
      },
    },
    async (args) => {
      try {
        const marketPrice =
          args.market_price !== undefined
            ? args.market_price
            : args.odds !== undefined
              ? oddsToImpliedProbability(args.odds, args.odds_format)
              : (() => {
                  throw new Error("Provide either market_price (0..1) or odds + odds_format.");
                })();

        const presetMap = { quarter: 0.25, half: 0.5, full: 1.0 } as const;
        const multiplier = args.kelly_multiplier ?? presetMap[args.kelly_fraction];

        const result = sizeKellyWithMonteCarlo({
          bankrollUsd: args.bankroll_usd,
          fairProbability: args.fair_probability,
          marketPrice,
          kellyMultiplier: multiplier,
          betsPerPath: args.bets_per_path,
          paths: args.paths,
          seed: args.seed,
        });

        return okJson(result);
      } catch (err) {
        return errResult("size_kelly", err);
      }
    }
  );
}
