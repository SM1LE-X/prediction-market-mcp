import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpServer, type RunningHttpServer } from "../../src/transports/http.js";

describe("MCP Streamable HTTP E2E v2", () => {
  let server: RunningHttpServer;
  let client: Client;

  beforeAll(async () => {
    server = startHttpServer({ port: 0, hostname: "127.0.0.1" });
    const transport = new StreamableHTTPClientTransport(new URL(server.url));
    client = new Client({ name: "e2e-http-client", version: "2.0.0" });
    await client.connect(transport);
  }, 15_000);

  afterAll(async () => {
    await client.close();
    await server.stop();
  });

  test("GET /.well-known/mcp/server-card.json returns 2027 discovery card", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/.well-known/mcp/server-card.json`);
    expect(res.status).toBe(200);
    const card = (await res.json()) as {
      serverInfo: { name: string; version: string };
      venues: string[];
      tools: string[];
      resources: string[];
    };
    expect(card.serverInfo.name).toBe("prediction-market-mcp");
    expect(card.serverInfo.version).toBe("2.0.0");
    expect(card.venues).toEqual(["polymarket", "kalshi", "manifold"]);
    expect(card.tools).toHaveLength(9);
    expect(card.resources).toContain("prediction-market://markets/{venue}/{id}");
  });

  test("GET /health returns ok, version 2.0.0, and all 3 venues", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      version: string;
      venues: Array<{ venue: string; ok: boolean }>;
    };
    expect(body.status).toBe("ok");
    expect(body.version).toBe("2.0.0");
    expect(body.venues.map((v) => v.venue).sort()).toEqual(["kalshi", "manifold", "polymarket"]);
  }, 15_000);

  test("lists all 9 tools and executes devig_odds over Streamable HTTP", async () => {
    const tools = await client.listTools();
    expect(tools.tools).toHaveLength(9);

    const res = await client.callTool({
      name: "devig_odds",
      arguments: { odds: [-120, 100], format: "american" },
    });
    expect(res.structuredContent).toBeDefined();
    expect((res.structuredContent as any).outcomes).toHaveLength(2);
  });
});
