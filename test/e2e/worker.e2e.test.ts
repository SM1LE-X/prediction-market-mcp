import { describe, expect, test } from "bun:test";
import worker from "../../src/worker.js";
import type { D1DatabaseLike, D1PreparedStatementLike, R2BucketLike } from "../../src/snapshotter/index.js";

describe("e2e: Cloudflare Workers stateless fetch() + scheduled() cron snapshotter", () => {
  test("GET /.well-known/mcp/server-card.json returns v3.1.0 stateless discovery card with 14 tools", async () => {
    const res = await worker.fetch(new Request("https://pm.workers.dev/.well-known/mcp/server-card.json"));
    expect(res.status).toBe(200);
    const card = (await res.json()) as any;
    expect(card.serverInfo.version).toBe("3.1.0");
    expect(card.serverInfo.package).toBe("@sm1le-x/prediction-market-mcp");
    expect(card.transports.streamableHttp.mode).toBe("stateless");
    expect(card.tools).toHaveLength(14);
    expect(card.tools).toContain("resolution_risk_diff");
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

  test("GET /tape/stats degrades cleanly in stateless-no-db mode", async () => {
    const res = await worker.fetch(new Request("https://pm.workers.dev/tape/stats"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.mode).toBe("stateless-no-db");
    expect(body.d1Bound).toBe(false);
    expect(body.r2Bound).toBe(false);
  });

  test("POST /mcp handles stateless initialize + fee_quote + resolution_risk_diff with structuredContent", async () => {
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
            clientInfo: { name: "cf-worker-test", version: "3.1.0" },
          },
        }),
      })
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as any;
    expect(initJson.result.serverInfo.version).toBe("3.1.0");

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

    const diffRes = await worker.fetch(
      new Request("https://pm.workers.dev/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "resolution_risk_diff",
            arguments: {
              market_a: {
                venue: "polymarket",
                question: "Will Bitcoin reach $150,000 in 2027?",
                resolution_rules: "Resolves Yes if Binance BTC/USDT trades at or above $150,000 at any point intraday.",
                close_time: "2027-12-31T23:59:59Z",
              },
              market_b: {
                venue: "limitless",
                question: "BTC above $150k in 2027",
                resolution_rules: "Resolves Yes if Binance BTC/USDT daily close closing price at expiration is at or above $150,000.",
                close_time: "2027-12-31T23:59:59Z",
              },
            },
          },
        }),
      })
    );
    expect(diffRes.status).toBe(200);
    const diffJson = (await diffRes.json()) as any;
    expect(diffJson.result.structuredContent.verdict).toBe("DIVERGENCE_TRAP");
    expect(diffJson.result.structuredContent.arbSafe).toBe(false);
    expect(diffJson.result.structuredContent.sameCanonicalEvent).toBe(true);
  });

  test("scheduled() cron writes partitioned NDJSON to R2 and batches SQL inserts to D1", async () => {
    const r2Writes: Array<{ key: string; body: string }> = [];
    const executedSql: Array<{ sql: string; params: unknown[] }> = [];

    const mockR2: R2BucketLike = {
      async put(key, value) {
        r2Writes.push({ key, body: String(value) });
        return { key };
      },
    };

    const mockD1: D1DatabaseLike = {
      prepare(query: string): D1PreparedStatementLike {
        const stmt: D1PreparedStatementLike & { _query?: string; _params?: unknown[] } = {
          _query: query,
          _params: [],
          bind(...values: unknown[]) {
            stmt._params = values;
            return stmt;
          },
          async first<T>() {
            return { count: executedSql.length, latest: "2027-01-02T05:00:00Z" } as unknown as T;
          },
          async all() {
            return { results: [], success: true };
          },
          async run() {
            executedSql.push({ sql: query, params: stmt._params ?? [] });
            return { success: true };
          },
        };
        return stmt;
      },
      async batch(statements) {
        for (const s of statements) {
          await s.run();
        }
        return [];
      },
    };

    let waitedPromise: Promise<unknown> | null = null;
    const result = await worker.scheduled(
      { cron: "*/5 * * * *", scheduledTime: Date.now() },
      { DB: mockD1, TAPE_BUCKET: mockR2 },
      { waitUntil: (p) => { waitedPromise = p; } }
    );
    if (waitedPromise) await waitedPromise;

    expect(result.mode).toBe("d1+r2");
    expect(r2Writes).toHaveLength(1);
    expect(r2Writes[0]!.key).toMatch(/^tape\/\d{4}\/\d{2}\/\d{2}\/\d{2}\/.+\.ndjson$/);

    const ndjsonLines = r2Writes[0]!.body.trim().split("\n").map((l) => JSON.parse(l));
    expect(ndjsonLines.length).toBeGreaterThan(0);

    const tableInserts = {
      canonical_events: executedSql.filter((q) => q.sql.includes("INSERT INTO canonical_events")).length,
      venue_mappings: executedSql.filter((q) => q.sql.includes("INSERT INTO venue_mappings")).length,
      l2_snapshots: executedSql.filter((q) => q.sql.includes("INSERT INTO l2_snapshots")).length,
    };
    expect(tableInserts.canonical_events).toBeGreaterThan(0);
    expect(tableInserts.venue_mappings).toBeGreaterThan(0);
    expect(tableInserts.l2_snapshots).toBeGreaterThan(0);

    // Also verify GET /tape/stats with D1 bound
    const statsRes = await worker.fetch(new Request("https://pm.workers.dev/tape/stats"), {
      DB: mockD1,
      TAPE_BUCKET: mockR2,
    });
    expect(statsRes.status).toBe(200);
    const statsJson = (await statsRes.json()) as any;
    expect(statsJson.mode).toBe("d1+r2");
    expect(statsJson.d1Bound).toBe(true);
    expect(statsJson.r2Bound).toBe(true);
  }, 30_000);
});
