import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpServer, type RunningHttpServer } from "../../src/transports/http.js";

describe("MCP Streamable HTTP E2E", () => {
  let server: RunningHttpServer;
  let client: Client;

  beforeAll(async () => {
    server = startHttpServer({ port: 0, hostname: "127.0.0.1" });
    const transport = new StreamableHTTPClientTransport(new URL(server.url));
    client = new Client({ name: "e2e-http-client", version: "1.0.0" });
    await client.connect(transport);
  }, 15_000);

  afterAll(async () => {
    await client.close();
    await server.stop();
  });

  test("GET /health returns ok, version, uptimeSec, and venues status", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      version: string;
      uptimeSec: number;
      venues: Array<{ venue: string; ok: boolean }>;
    };
    expect(body.status).toBe("ok");
    expect(body.version).toBe("1.0.0");
    expect(typeof body.uptimeSec).toBe("number");
    expect(body.venues.map((v) => v.venue).sort()).toEqual(["kalshi", "polymarket"]);
  }, 15_000);

  test("lists tools and calls devig_odds over Streamable HTTP", async () => {
    const tools = await client.listTools();
    expect(tools.tools.length).toBe(7);

    const res = await client.callTool({
      name: "devig_odds",
      arguments: { odds: [-120, 100], format: "american" },
    });
    const content = res.content as Array<{ type: string; text?: string }>;
    const parsed = JSON.parse(content[0]!.text!);
    expect(parsed.holdPct).toBeGreaterThan(0);
    expect(parsed.outcomes).toHaveLength(2);
  });
});
