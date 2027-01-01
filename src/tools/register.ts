import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  compareBinaryVenues,
  devigOdds,
  oddsToImpliedProbability,
  simulateOrderbookSweep,
  sizeKellyWithMonteCarlo,
  sizePortfolioKelly,
} from "../lib/quant.js";
import type { VenueService } from "../venues/index.js";

const VENUE_ENUM = z.enum(["polymarket", "kalshi", "manifold"]);

function okResult<T extends object>(data: T) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data),
      },
    ],
    structuredContent: data as Record<string, unknown>,
  };
}

function errResult(tool: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message, tool }),
      },
    ],
  };
}

export const TOOL_NAMES = [
  "search_markets",
  "get_market",
  "get_orderbook",
  "simulate_sweep",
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
        "Unified live search across Polymarket, Kalshi, and Manifold active markets with server-side query recall, category filter, minimum 24h volume, and lean context-friendly payloads.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: z.enum(["all", "polymarket", "kalshi", "manifold"]).default("all").describe("Venue scope to query"),
        query: z.string().optional().describe("Keyword search across question, slug, ticker, and category"),
        category: z.string().optional().describe("Filter by category substring (e.g. Sports, Crypto, Politics, Tech)"),
        minVolume24h: z.number().min(0).optional().describe("Minimum 24-hour volume"),
        sort: z
          .enum(["volume24h", "liquidity", "spread", "closing_soon"])
          .default("volume24h")
          .describe("Result ordering"),
        limit: z.number().int().min(1).max(100).default(15).describe("Maximum markets to return (1-100)"),
      },
    },
    async (args) => {
      try {
        const result = await venues.searchMarkets(args);
        return okResult(result);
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
        "Fetch full live market metadata for a single Polymarket (numeric id/slug), Kalshi (ticker), or Manifold (id/slug) contract including outcomes, implied probabilities, American/Decimal odds, full resolution rules, and CLOB token IDs.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM.describe("Target prediction market venue"),
        id: z.string().min(1).describe("Polymarket id/slug, Kalshi ticker (e.g. KXELONMARS-99), or Manifold id/slug"),
      },
    },
    async ({ venue, id }) => {
      try {
        const market = await venues.getMarket(venue, id);
        return okResult(market);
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
        "Fetch live CLOB depth (Polymarket/Kalshi) or synthetic CPMM depth (Manifold) with bids/asks, midpoint, spread (bps), cumulative USD depth, and microstructure metrics (orderbook imbalance ratio, size-weighted microprice, effective $1k spread).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM.describe("Target prediction market venue"),
        market_id: z
          .string()
          .min(1)
          .describe("Polymarket token_id/id/slug, Kalshi ticker, or Manifold id/slug"),
        outcome: z.enum(["yes", "no"]).default("yes").describe("Which binary outcome side to inspect"),
        depth: z.number().int().min(1).max(50).default(15).describe("Maximum price levels per side (1-50)"),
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
        "Sweeps live ask liquidity for a Polymarket, Kalshi, or Manifold contract with a USD notional budget, returning exact VWAP fill price, price impact (bps), shares filled, max payout, and unfilled USD.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM.describe("Target prediction market venue"),
        market_id: z.string().min(1).describe("Polymarket token_id/id/slug, Kalshi ticker, or Manifold id/slug"),
        side: z.enum(["buy_yes", "buy_no"]).describe("Side to buy by sweeping ask liquidity"),
        usd_size: z.number().positive().max(10_000_000).describe("Order size in USD to simulate sweeping"),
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

  // 5. get_price_history
  server.registerTool(
    "get_price_history",
    {
      title: "Get Live Price History & Steam Signals",
      description:
        "Fetches live historical price points from Polymarket Data API v2, Kalshi candlesticks, or Manifold bet tape, returning 1h/24h deltas (bps), high/low range, realized volatility (bps), and a steam/momentum flag.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        venue: VENUE_ENUM.describe("Target prediction market venue"),
        market_id: z.string().min(1).describe("Polymarket token_id/id/slug, Kalshi ticker, or Manifold id/slug"),
        interval: z.enum(["6h", "1d", "1w", "1m"]).default("1d").describe("Lookback window"),
        outcome: z.enum(["yes", "no"]).default("yes").describe("Outcome side (for Polymarket)"),
      },
    },
    async ({ venue, market_id, interval, outcome }) => {
      try {
        const history = await venues.getPriceHistory(venue, market_id, interval, outcome);
        return okResult(history);
      } catch (err) {
        return errResult("get_price_history", err);
      }
    }
  );

  // 6. scan_opportunities
  server.registerTool(
    "scan_opportunities",
    {
      title: "Scan Multi-Venue Opportunities",
      description:
        "Live multi-venue scanner across Polymarket, Kalshi, and Manifold surfacing: (1) tightest-spread liquid markets, (2) multi-outcome Polymarket negRisk Dutch-book/overround anomalies, (3) cross-venue price divergences in bps, and (4) wide-spread market-making candidates.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        min_volume_24h: z.number().min(0).default(1000).describe("Minimum 24h volume filter for tight-spread list"),
        min_divergence_bps: z
          .number()
          .int()
          .min(25)
          .max(5000)
          .default(150)
          .describe("Minimum cross-venue price divergence in bps"),
        limit: z.number().int().min(1).max(25).default(6).describe("Max rows per opportunity bucket"),
      },
    },
    async ({ min_volume_24h, min_divergence_bps, limit }) => {
      try {
        const scan = await venues.scanOpportunities({
          minVolume24h: min_volume_24h,
          minDivergenceBps: min_divergence_bps,
          limit,
        });
        return okResult(scan);
      } catch (err) {
        return errResult("scan_opportunities", err);
      }
    }
  );

  // 7. devig_odds
  server.registerTool(
    "devig_odds",
    {
      title: "De-Vig Sportsbook or Market Odds",
      description:
        "Strips bookmaker hold (vig) from two-way or multi-way odds in American, Decimal, or Implied format using both Power (Shin-equivalent) and Proportional de-vig methods, and optionally computes EV% and edge in bps against a target market price.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
        return okResult(result);
      } catch (err) {
        return errResult("devig_odds", err);
      }
    }
  );

  // 8. compare_markets
  server.registerTool(
    "compare_markets",
    {
      title: "Compare Cross-Venue Markets & Arbitrage",
      description:
        "Compares a binary prediction market (Venue A) against either a second prediction market (Venue B) or a two-way sportsbook line, detecting guaranteed arbitrage (combined effective implied < 1), net ROI% after fees, exact USD hedge splits, and fair-value edge.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        venue_a_name: z.string().default("Polymarket").describe("Name of Venue A"),
        venue_a_yes: z.number().gt(0).lt(1).describe("Venue A YES ask price in (0, 1)"),
        venue_a_no: z.number().gt(0).lt(1).optional().describe("Venue A NO ask price in (0, 1); defaults to 1 - venue_a_yes"),
        venue_a_fee_bps: z.number().min(0).max(2000).default(0).describe("Venue A taker fee in basis points"),
        venue_b_name: z.string().optional().describe("Name of Venue B or Sportsbook"),
        venue_b_yes: z.number().gt(0).lt(1).optional().describe("Venue B YES ask price in (0, 1) (use this OR sportsbook_odds)"),
        venue_b_no: z.number().gt(0).lt(1).optional().describe("Venue B NO ask price in (0, 1); defaults to 1 - venue_b_yes"),
        venue_b_fee_bps: z.number().min(0).max(2000).default(0).describe("Venue B fee in basis points"),
        sportsbook_odds: z.tuple([z.number(), z.number()]).optional().describe("Two-way sportsbook odds [YES, NO]"),
        sportsbook_format: z.enum(["american", "decimal", "implied"]).default("american").describe("Format of sportsbook_odds"),
        total_stake_usd: z.number().positive().default(1000).describe("Total combined stake in USD to split"),
      },
    },
    async (args) => {
      try {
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

        return okResult({
          ...comparison,
          ...(sportsbookDevig ? { sportsbookDevig } : {}),
        });
      } catch (err) {
        return errResult("compare_markets", err);
      }
    }
  );

  // 9. size_kelly (Single-Bet Monte Carlo OR Correlated Multi-Bet Portfolio Kelly)
  server.registerTool(
    "size_kelly",
    {
      title: "Fractional & Correlated Portfolio Kelly Sizing",
      description:
        "Sizes either (A) a single bet with fractional Kelly + seeded Monte Carlo risk simulation (p10/p50/p90, P(profit), p95 max drawdown), OR (B) a correlated multi-bet portfolio (pass bets[] + correlation + max_total_exposure_pct) using covariance-adjusted Kelly allocation.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        bankroll_usd: z.number().positive().describe("Current bankroll in USD"),
        fair_probability: z.number().gt(0).lt(1).optional().describe("Single-bet mode: estimated true win probability in (0, 1)"),
        market_price: z.number().gt(0).lt(1).optional().describe("Single-bet mode: contract price in (0, 1)"),
        odds: z.number().optional().describe("Single-bet mode alternative to market_price: market odds"),
        odds_format: z.enum(["american", "decimal", "implied"]).default("american").describe("Format of odds"),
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
          .optional()
          .describe("Portfolio mode: list of simultaneous bets to size jointly with covariance adjustment"),
        correlation: z
          .number()
          .min(0)
          .lt(0.99)
          .default(0)
          .describe("Portfolio mode: pairwise outcome correlation rho in [0, 0.99)"),
        max_total_exposure_pct: z
          .number()
          .gt(0)
          .lte(100)
          .default(35)
          .describe("Portfolio mode: hard cap on combined bankroll exposure %"),
        kelly_fraction: z.enum(["quarter", "half", "full"]).default("quarter").describe("Preset Kelly fraction"),
        kelly_multiplier: z.number().gt(0).lte(2).optional().describe("Optional custom Kelly multiplier"),
        bets_per_path: z.number().int().min(1).max(2000).default(100).describe("Single-bet Monte Carlo horizon"),
        paths: z.number().int().min(50).max(5000).default(500).describe("Single-bet Monte Carlo paths"),
        seed: z.number().int().default(42).describe("Deterministic PRNG seed"),
      },
    },
    async (args) => {
      try {
        const presetMap = { quarter: 0.25, half: 0.5, full: 1.0 } as const;
        const multiplier = args.kelly_multiplier ?? presetMap[args.kelly_fraction];

        if (args.bets && args.bets.length > 0) {
          const portfolio = sizePortfolioKelly({
            bankrollUsd: args.bankroll_usd,
            bets: args.bets.map((b) => ({
              label: b.label,
              fairProbability: b.fair_probability,
              marketPrice: b.market_price,
            })),
            kellyMultiplier: multiplier,
            correlation: args.correlation,
            maxTotalExposurePct: args.max_total_exposure_pct,
          });
          return okResult(portfolio);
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

        const result = sizeKellyWithMonteCarlo({
          bankrollUsd: args.bankroll_usd,
          fairProbability: args.fair_probability,
          marketPrice,
          kellyMultiplier: multiplier,
          betsPerPath: args.bets_per_path,
          paths: args.paths,
          seed: args.seed,
        });

        return okResult(result);
      } catch (err) {
        return errResult("size_kelly", err);
      }
    }
  );
}
