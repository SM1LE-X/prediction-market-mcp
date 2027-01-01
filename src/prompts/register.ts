import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "find_edge",
    {
      title: "Find Cross-Venue Edge",
      description:
        "Guided quant workflow to search active prediction markets, inspect live orderbook spreads, de-vig sharp reference odds, and size any positive-EV edge with fractional Kelly.",
      argsSchema: {
        topic: z.string().describe("Market topic, sport, or event keyword to investigate"),
        bankroll_usd: z.string().optional().describe("Optional bankroll in USD for Kelly sizing (default 10000)"),
      },
    },
    ({ topic, bankroll_usd }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Investigate prediction-market pricing and potential +EV edge for "${topic}".`,
              "Follow this exact workflow using the available MCP tools:",
              `1. Call search_markets(venue="all", query="${topic}", sort="volume24h", limit=10) to find liquid Polymarket and Kalshi contracts.`,
              "2. For the top 2-3 most liquid matches, call get_orderbook to inspect real best bid/ask, spread in bps, and top-of-book USD depth.",
              "3. If a matching contract exists on both venues or against a sharp sportsbook line, call compare_markets and devig_odds to quantify fair probability, hold%, and edge in bps.",
              `4. If edge > 100 bps, call simulate_sweep for realistic execution size and size_kelly(bankroll_usd=${bankroll_usd ?? "10000"}, kelly_fraction="quarter") to report recommended stake and 95th-percentile drawdown.`,
              "Present a concise desk memo with exact numbers, liquidity caveats, and resolution-rule differences.",
            ].join("\n"),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "analyze_market_liquidity",
    {
      title: "Analyze Market Liquidity & Slippage",
      description:
        "Evaluate live orderbook depth and VWAP slippage across multiple clip sizes ($500, $2,500, $10,000) for a specific market.",
      argsSchema: {
        venue: z.enum(["polymarket", "kalshi"]).describe("Venue name"),
        market_id: z.string().describe("Polymarket market id/slug/token_id or Kalshi ticker"),
      },
    },
    ({ venue, market_id }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Run a liquidity & execution-cost audit on ${venue} market "${market_id}".`,
              `1. Call get_market(venue="${venue}", id="${market_id}") and get_orderbook(venue="${venue}", market_id="${market_id}", outcome="yes").`,
              "2. Call simulate_sweep on buy_yes for $500, $2,500, and $10,000.",
              "3. Summarize best bid/ask, spread (bps), total visible depth, VWAP fill prices, price impact (bps) at each clip size, and max fillable size before 150 bps of slippage.",
            ].join("\n"),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "audit_resolution_risk",
    {
      title: "Audit Market Resolution Risk",
      description:
        "Inspect a market's resolution source, wording, close time, and edge cases to catch ambiguous '99c sure-thing' traps before trading.",
      argsSchema: {
        venue: z.enum(["polymarket", "kalshi"]).describe("Venue name"),
        market_id: z.string().describe("Polymarket market id/slug or Kalshi ticker"),
      },
    },
    ({ venue, market_id }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Audit the settlement & resolution risk of ${venue} market "${market_id}".`,
              `1. Call get_market(venue="${venue}", id="${market_id}") to pull the exact resolutionSource, resolutionRules, closeTime, and current prices.`,
              "2. Flag any ambiguous definitions, timezone/deadline traps, dispute-window risks (e.g., UMA oracle disputes or early-close rules), or mismatch between the headline question and the binding rules text.",
              "3. Rate overall resolution clarity (Low / Medium / High risk) and list specific failure scenarios.",
            ].join("\n"),
          },
        },
      ],
    })
  );
}
