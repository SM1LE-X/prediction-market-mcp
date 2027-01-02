import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";

const CLI_PATH = resolve(import.meta.dir, "../../dist/cli.js");

function parseToolResult(result: Awaited<ReturnType<Client["callTool"]>>): any {
  if (result.structuredContent) return result.structuredContent;
  const content = result.content as Array<{ type: string; text?: string }>;
  const first = content.find((c) => c.type === "text");
  if (!first?.text) throw new Error("Missing text content in tool result");
  return JSON.parse(first.text);
}

describe("MCP stdio E2E v2.1 (spawned via Node.js dist/cli.js)", () => {
  let client: Client;
  let transport: StdioClientTransport;

  beforeAll(async () => {
    transport = new StdioClientTransport({
      command: "node",
      args: [CLI_PATH],
      env: { ...process.env, LOG_LEVEL: "error" },
    });
    client = new Client({ name: "e2e-stdio-node-client", version: "2.1.0" });
    await client.connect(transport);
  }, 15_000);

  afterAll(async () => {
    await client.close();
  });

  test("lists all 9 tools with annotations, static resource, resource template, and 3 prompts", async () => {
    const [toolsRes, resourcesRes, templatesRes, promptsRes] = await Promise.all([
      client.listTools(),
      client.listResources(),
      client.listResourceTemplates(),
      client.listPrompts(),
    ]);

    const toolNames = toolsRes.tools.map((t) => t.name).sort();
    expect(toolNames).toEqual([
      "compare_markets",
      "devig_odds",
      "get_market",
      "get_orderbook",
      "get_price_history",
      "scan_opportunities",
      "search_markets",
      "simulate_sweep",
      "size_kelly",
    ]);

    for (const tool of toolsRes.tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }

    expect(resourcesRes.resources.map((r) => r.uri)).toContain("prediction-market://venues/status");
    expect(templatesRes.resourceTemplates.map((t) => t.uriTemplate)).toContain(
      "prediction-market://markets/{venue}/{id}"
    );
    expect(promptsRes.prompts.map((p) => p.name).sort()).toEqual([
      "analyze_market_liquidity",
      "audit_resolution_risk",
      "find_edge",
    ]);

    // Verify all 3 prompts resolve cleanly
    const [p1, p2, p3] = await Promise.all([
      client.getPrompt({ name: "find_edge", arguments: { topic: "Fed rates" } }),
      client.getPrompt({ name: "analyze_market_liquidity", arguments: { venue: "polymarket", market_id: "561229" } }),
      client.getPrompt({ name: "audit_resolution_risk", arguments: { venue: "kalshi", market_id: "KXELONMARS-99" } }),
    ]);
    expect(p1.messages.length).toBeGreaterThan(0);
    expect(p2.messages.length).toBeGreaterThan(0);
    expect(p3.messages.length).toBeGreaterThan(0);
  });

  test("executes quant tools (devig_odds, compare_markets, single + portfolio size_kelly)", async () => {
    const devigRaw = await client.callTool({
      name: "devig_odds",
      arguments: { odds: [-110, -110], format: "american", target_market_price: 0.45 },
    });
    expect(devigRaw.structuredContent).toBeDefined();
    expect(parseToolResult(devigRaw).edgeAnalysis.edgeBpsPower).toBe(500);

    const cmp = parseToolResult(
      await client.callTool({
        name: "compare_markets",
        arguments: {
          venue_a_name: "Polymarket",
          venue_a_yes: 0.45,
          venue_b_name: "Kalshi",
          venue_b_yes: 0.50,
          venue_b_no: 0.50,
          total_stake_usd: 1000,
        },
      })
    );
    expect(cmp.hasArbitrage).toBe(true);

    const singleKelly = parseToolResult(
      await client.callTool({
        name: "size_kelly",
        arguments: { bankroll_usd: 10_000, fair_probability: 0.58, market_price: 0.50, kelly_fraction: "quarter" },
      })
    );
    expect(singleKelly.recommendedStakeUsd).toBeGreaterThan(0);

    const portfolio = parseToolResult(
      await client.callTool({
        name: "size_kelly",
        arguments: {
          bankroll_usd: 10_000,
          kelly_fraction: "half",
          correlation: 0.45,
          max_total_exposure_pct: 25,
          bets: [
            { label: "NBA Leg 1", fair_probability: 0.58, market_price: 0.50 },
            { label: "NBA Leg 2", fair_probability: 0.60, market_price: 0.52 },
          ],
        },
      })
    );
    expect(portfolio.mode).toBe("portfolio");
    expect(portfolio.totalAllocatedPct).toBeLessThanOrEqual(25);
  });

  test("executes live 3-venue search, get_market, resource template, orderbook, simulate_sweep, price history, and scanner", async () => {
    const search = parseToolResult(
      await client.callTool({
        name: "search_markets",
        arguments: { venue: "all", limit: 6, sort: "volume24h" },
      })
    );
    expect(search.count).toBeGreaterThan(0);

    const polyMarket = search.markets.find((m: any) => m.venue === "polymarket");
    expect(polyMarket).toBeDefined();

    const detail = parseToolResult(
      await client.callTool({
        name: "get_market",
        arguments: { venue: "polymarket", id: polyMarket.id },
      })
    );
    expect(detail.id).toBe(polyMarket.id);

    const resRead = await client.readResource({
      uri: `prediction-market://markets/polymarket/${polyMarket.id}`,
    });
    expect(JSON.parse((resRead.contents[0] as any).text).id).toBe(polyMarket.id);

    const book = parseToolResult(
      await client.callTool({
        name: "get_orderbook",
        arguments: { venue: "polymarket", market_id: polyMarket.id, outcome: "yes", depth: 5 },
      })
    );
    expect(book.microstructure.bookType).toBe("clob");

    const sweep = parseToolResult(
      await client.callTool({
        name: "simulate_sweep",
        arguments: { venue: "polymarket", market_id: polyMarket.id, side: "buy_yes", usd_size: 500 },
      })
    );
    expect(sweep.simulation.requestedUsd).toBe(500);

    const hist = parseToolResult(
      await client.callTool({
        name: "get_price_history",
        arguments: { venue: "polymarket", market_id: polyMarket.id, interval: "1d" },
      })
    );
    expect(hist.venue).toBe("polymarket");

    const scan = parseToolResult(
      await client.callTool({
        name: "scan_opportunities",
        arguments: { limit: 4 },
      })
    );
    expect(scan.marketsScanned).toBeGreaterThan(20);
  }, 35_000);
});
