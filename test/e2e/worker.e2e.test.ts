import { describe, expect, test } from "bun:test";
import worker from "../../src/worker.js";

describe("Cloudflare Workers stateless fetch() E2E", () => {
  test("GET /.well-known/mcp/server-card.json returns v3.0.0 stateless discovery card", async () => {
    const res = await worker.fetch(new Request("https://pm.workers.dev/.well-known/mcp/server-card.json"));
    expect(res.status).toBe(200);
    const card = (await res.json()) as any;
    expect(card.serverInfo.version).toBe("3.0.0");
    expect(card.serverInfo.package).toBe("@sm1le-x/prediction-market-mcp");
    expect(card.transports.streamableHttp.mode).toBe("stateless");
    expect(card.tools).toHaveLength(13);
    expect(card.venues.realMoney).toEqual(["polymarket", "kalshi", "limitless"]);
    expect(card.venues.sentimentOnly).toEqual(["manifold"]);
  });

  test("GET /health returns all 4 live venues", async () => {
    const res = await worker.fetch(new Request("https://pm.workers.dev/health"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("ok");
    expect(body.mode).toBe("stateless");
    expect(body.venues.map((v: any) => v.venue).sort()).toEqual(["kalshi", "limitless", "manifold", "polymarket"]);
  }, 15_000);

  test("POST /mcp handles stateless initialize + tools/call (fee_quote) with structuredContent", async () => {
    const initRes = await worker.fetch(
      new Request("https://pm.workers.dev/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "cf-worker-test", version: "3.0.0" },
          },
        }),
      })
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as any;
    expect(initJson.result.serverInfo.version).toBe("3.0.0");

    const callRes = await worker.fetch(
      new Request("https://pm.workers.dev/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "fee_quote",
            arguments: { venue: "kalshi", price: 0.5, shares: 100 },
          },
        }),
      })
    );
    expect(callRes.status).toBe(200);
    const callJson = (await callRes.json()) as any;
    expect(callJson.result.structuredContent.feeUsd).toBe(1.75);
  });
});
