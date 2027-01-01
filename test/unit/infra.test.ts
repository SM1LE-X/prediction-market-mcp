import { describe, expect, test } from "bun:test";
import { TtlLruCache } from "../../src/lib/cache.js";
import { HttpError, ResilientHttpClient } from "../../src/lib/http.js";

describe("TtlLruCache", () => {
  test("enforces TTL expiration and LRU eviction while tracking stats", () => {
    const cache = new TtlLruCache<number>("test", 1000, 2);
    cache.set("a", 1, 1000, 100);
    cache.set("b", 2, 1000, 100);
    expect(cache.get("a", 200)).toBe(1); // refreshes "a", so "b" is LRU
    cache.set("c", 3, 1000, 200); // evicts "b"
    expect(cache.get("b", 200)).toBeUndefined();
    expect(cache.get("a", 200)).toBe(1);
    expect(cache.get("a", 1500)).toBeUndefined(); // expired

    const st = cache.stats();
    expect(st.hits).toBe(2);
    expect(st.misses).toBe(2);
    expect(st.evictions).toBe(2);
  });
});

describe("ResilientHttpClient", () => {
  test("retries on 429/503 and succeeds on subsequent attempt", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls += 1;
      if (calls < 3) {
        return new Response("rate limited", { status: 429 });
      }
      return Response.json({ ok: true, attempt: calls });
    }) as unknown as typeof fetch;

    const client = new ResilientHttpClient({ maxRetries: 3, baseDelayMs: 5, fetchImpl: mockFetch });
    const data = await client.getJson<{ ok: boolean; attempt: number }>("https://example.test/api");
    expect(data).toEqual({ ok: true, attempt: 3 });
    expect(calls).toBe(3);
  });

  test("does not retry non-retryable 404 errors", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls += 1;
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const client = new ResilientHttpClient({ maxRetries: 3, baseDelayMs: 5, fetchImpl: mockFetch });
    await expect(client.getJson("https://example.test/missing")).rejects.toBeInstanceOf(HttpError);
    expect(calls).toBe(1);
  });
});
