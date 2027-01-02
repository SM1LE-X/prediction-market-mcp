import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpServer, type RunningHttpServer } from "../../src/transports/http.js";

describe("MCP Stateless Streamable HTTP E2E v3.0", () => {
  let server: RunningHttpServer;
  let client: Client;

  beforeAll(async () => {
    server = await startHttpServer({ port: 0, hostname: "127.0.0.1" });
    const transport = new StreamableHTTPClientTransport(new URL(server.url));
    client = new Client({ name: "e2e-http-client", version: "3.1.0" });
    await client.connect(transport);
  }, 15_000);

  afterAll(async () => {
    await client.close();
    await server.stop();
  });

  test("GET /.well-known/mcp/server-card.json & GET /health report v3.1.0 and 4 venues", async () => {
    const [cardRes, healthRes] = await Promise.all([
      fetch(`http://127.0.0.1:${server.port}/.well-known/mcp/server-card.json`),
      fetch(`http://127.0.0.1:${server.port}/health`),
    ]);
    expect(cardRes.status).toBe(200);
    expect(healthRes.status).toBe(200);
    const card = (await cardRes.json()) as any;
    const health = (await healthRes.json()) as any;
    expect(card.serverInfo.version).toBe("3.1.0");
    expect(card.tools).toHaveLength(14);
    expect(health.mode).toBe("stateless");
    expect(health.venues.map((v: any) => v.venue).sort()).toEqual(["kalshi", "limitless", "manifold", "polymarket"]);
  }, 15_000);

  test("lists all 13 tools and executes fee_quote over stateless Streamable HTTP", async () => {
    const tools = await client.listTools();
    expect(tools.tools).toHaveLength(14);

    const res = await client.callTool({
      name: "fee_quote",
      arguments: { venue: "polymarket", price: 0.5, shares: 1000, category: "Crypto" },
    });
    expect((res.structuredContent as any).feeUsd).toBe(12.5);
  });
});
