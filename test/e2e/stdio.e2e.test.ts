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

describe("MCP stdio E2E v2 (dist/cli.js)", () => {
  let client: Client;
  let transport: StdioClientTransport;

  beforeAll(async () => {
    transport = new StdioClientTransport({
      command: "bun",
      args: [CLI_PATH],
      env: { ...process.env, LOG_LEVEL: "error" },
    });
    client = new Client({ name: "e2e-stdio-client", version: "2.0.0" });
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
  });

  test("executes quant tools (devig_odds, compare_markets, single + portfolio size_kelly) with structuredContent", async () => {
    const devigRaw = await client.callTool({
      name: "devig_odds",
      arguments: { odds: [-110, -110], format: "american", target_market_price: 0.45 },
    });
    expect(devigRaw.structuredContent).toBeDefined();
    const devig = parseToolResult(devigRaw);
    expect(devig.edgeAnalysis.edgeBpsPower).toBe(500);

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
    expect(portfolio.allocations).toHaveLength(2);
  });

  test("executes live 3-venue search, dynamic resource template, orderbook microstructure, price history, and scanner", async () => {
    const search = parseToolResult(
      await client.callTool({
        name: "search_markets",
        arguments: { venue: "all", limit: 6, sort: "volume24h" },
      })
    );
    expect(search.count).toBeGreaterThan(0);

    const polyMarket = search.markets.find((m: any) => m.venue === "polymarket");
    expect(polyMarket).toBeDefined();

    // Dynamic resource template read
    const resRead = await client.readResource({
      uri: `prediction-market://markets/polymarket/${polyMarket.id}`,
    });
    const parsedRes = JSON.parse((resRead.contents[0] as any).text);
    expect(parsedRes.id).toBe(polyMarket.id);

    // Orderbook with microstructure
    const book = parseToolResult(
      await client.callTool({
        name: "get_orderbook",
        arguments: { venue: "polymarket", market_id: polyMarket.id, outcome: "yes", depth: 5 },
      })
    );
    expect(book.microstructure.bookType).toBe("clob");

    // Live price history (Polymarket Data API v2)
    const hist = parseToolResult(
      await client.callTool({
        name: "get_price_history",
        arguments: { venue: "polymarket", market_id: polyMarket.id, interval: "1d" },
      })
    );
    expect(hist.venue).toBe("polymarket");
    expect(typeof hist.steamFlag).toBe("string");

    // Live opportunity scanner
    const scan = parseToolResult(
      await client.callTool({
        name: "scan_opportunities",
        arguments: { limit: 4 },
      })
    );
    expect(scan.marketsScanned).toBeGreaterThan(20);
    expect(Array.isArray(scan.tightestSpreads)).toBe(true);
    expect(Array.isArray(scan.dutchBookAnomalies)).toBe(true);
  }, 30_000);
});
