import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";

const CLI_PATH = resolve(import.meta.dir, "../../dist/cli.js");

function parseToolText(result: Awaited<ReturnType<Client["callTool"]>>): any {
  const content = result.content as Array<{ type: string; text?: string }>;
  const first = content.find((c) => c.type === "text");
  if (!first?.text) throw new Error("Missing text content in tool result");
  return JSON.parse(first.text);
}

describe("MCP stdio E2E (dist/cli.js)", () => {
  let client: Client;
  let transport: StdioClientTransport;

  beforeAll(async () => {
    transport = new StdioClientTransport({
      command: "bun",
      args: [CLI_PATH],
      env: { ...process.env, LOG_LEVEL: "error" },
    });
    client = new Client({ name: "e2e-stdio-client", version: "1.0.0" });
    await client.connect(transport);
  }, 15_000);

  afterAll(async () => {
    await client.close();
  });

  test("lists all 7 tools, 1 resource, and 3 prompts", async () => {
    const [toolsRes, resourcesRes, promptsRes] = await Promise.all([
      client.listTools(),
      client.listResources(),
      client.listPrompts(),
    ]);

    const toolNames = toolsRes.tools.map((t) => t.name).sort();
    expect(toolNames).toEqual([
      "compare_markets",
      "devig_odds",
      "get_market",
      "get_orderbook",
      "search_markets",
      "simulate_sweep",
      "size_kelly",
    ]);

    expect(resourcesRes.resources.map((r) => r.uri)).toContain("prediction-market://venues/status");
    expect(promptsRes.prompts.map((p) => p.name).sort()).toEqual([
      "analyze_market_liquidity",
      "audit_resolution_risk",
      "find_edge",
    ]);
  });

  test("executes quant tools (devig_odds, compare_markets, size_kelly)", async () => {
    const devig = parseToolText(
      await client.callTool({
        name: "devig_odds",
        arguments: { odds: [-110, -110], format: "american", target_market_price: 0.45 },
      })
    );
    expect(devig.holdPct).toBeCloseTo(4.545, 2);
    expect(devig.edgeAnalysis.edgeBpsPower).toBe(500);

    const cmp = parseToolText(
      await client.callTool({
        name: "compare_markets",
        arguments: {
          venue_a_name: "Polymarket",
          venue_a_yes: 0.44,
          venue_b_name: "Kalshi",
          venue_b_yes: 0.50,
          venue_b_no: 0.50,
          total_stake_usd: 1000,
        },
      })
    );
    expect(cmp.hasArbitrage).toBe(true);
    expect(cmp.bestStrategy.netRoiPct).toBeGreaterThan(5);

    const kelly = parseToolText(
      await client.callTool({
        name: "size_kelly",
        arguments: {
          bankroll_usd: 10_000,
          fair_probability: 0.58,
          market_price: 0.50,
          kelly_fraction: "quarter",
          paths: 200,
          bets_per_path: 50,
          seed: 7,
        },
      })
    );
    expect(kelly.recommendedStakeUsd).toBeGreaterThan(0);
    expect(kelly.monteCarlo.paths).toBe(200);
  });

  test("executes live search_markets and live get_orderbook", async () => {
    const search = parseToolText(
      await client.callTool({
        name: "search_markets",
        arguments: { venue: "all", limit: 5, sort: "volume24h" },
      })
    );
    expect(search.count).toBeGreaterThan(0);
    expect(Array.isArray(search.markets)).toBe(true);

    const polyMarket = search.markets.find((m: any) => m.venue === "polymarket");
    expect(polyMarket).toBeDefined();

    const book = parseToolText(
      await client.callTool({
        name: "get_orderbook",
        arguments: { venue: "polymarket", market_id: polyMarket.id, outcome: "yes", depth: 5 },
      })
    );
    expect(book.venue).toBe("polymarket");
    expect(Array.isArray(book.bids)).toBe(true);
    expect(Array.isArray(book.asks)).toBe(true);
  }, 25_000);
});
