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

describe("MCP stdio E2E v3.0 (spawned via Node.js dist/cli.js)", () => {
  let client: Client;
  let transport: StdioClientTransport;

  beforeAll(async () => {
    transport = new StdioClientTransport({
      command: "node",
      args: [CLI_PATH],
      env: { ...process.env, LOG_LEVEL: "error" },
    });
    client = new Client({ name: "e2e-stdio-v3", version: "3.1.0" });
    await client.connect(transport);
  }, 15_000);

  afterAll(async () => {
    await client.close();
  });

  test("lists all 13 tools with outputSchema & annotations, resources, and prompts", async () => {
    const [toolsRes, resourcesRes, templatesRes, promptsRes] = await Promise.all([
      client.listTools(),
      client.listResources(),
      client.listResourceTemplates(),
      client.listPrompts(),
    ]);

    expect(toolsRes.tools).toHaveLength(14);
    for (const t of toolsRes.tools) {
      expect(t.outputSchema).toBeDefined();
      expect(t.annotations?.readOnlyHint).toBe(true);
    }
    expect(resourcesRes.resources.map((r) => r.uri)).toContain("prediction-market://venues/status");
    expect(templatesRes.resourceTemplates.map((t) => t.uriTemplate)).toContain(
      "prediction-market://markets/{venue}/{id}"
    );
    expect(promptsRes.prompts).toHaveLength(3);
  });

  test("executes live v3 tools: search_markets, executable_edge, smart_money_flow, match_market, scan_opportunities", async () => {
    const search = parseToolResult(
      await client.callTool({
        name: "search_markets",
        arguments: { venue: "real_money", limit: 6, sort: "volume24h" },
      })
    );
    expect(search.count).toBeGreaterThan(0);

    const polyMarket = search.markets.find((m: any) => m.venue === "polymarket" && m.outcomes[0].price > 0.05 && m.outcomes[0].price < 0.95)
      ?? search.markets.find((m: any) => m.venue === "polymarket");
    expect(polyMarket).toBeDefined();

    const [edge, flow, matched, scan] = await Promise.all([
      client.callTool({
        name: "executable_edge",
        arguments: {
          venue: "polymarket",
          market_id: polyMarket.id,
          side: "buy_yes",
          fair_probability: Math.min(0.95, polyMarket.outcomes[0].price + 0.04),
          usd_size: 500,
        },
      }),
      client.callTool({
        name: "smart_money_flow",
        arguments: { market_id: polyMarket.id, min_trade_usd: 100 },
      }),
      client.callTool({
        name: "match_market",
        arguments: { venue: "polymarket", id: polyMarket.id, limit: 3 },
      }),
      client.callTool({
        name: "scan_opportunities",
        arguments: { limit: 3 },
      }),
    ]);

    expect(typeof parseToolResult(edge).executable).toBe("boolean");
    expect(parseToolResult(flow).venue).toBe("polymarket");
    expect(parseToolResult(matched).source.id).toBe(polyMarket.id);
    expect(parseToolResult(scan).marketsScanned).toBeGreaterThan(30);
  }, 35_000);
});
