import { createStatelessWebHandler } from "./transports/web-handler.js";
import { VenueService } from "./venues/index.js";
import {
  captureLiveSnapshot,
  persistSnapshotToCloudflare,
  type PersistSnapshotResult,
  type WorkerEnv,
} from "./snapshotter/index.js";

const venues = new VenueService();
const handler = createStatelessWebHandler(venues);

async function handleTapeStats(env: WorkerEnv = {}): Promise<Response> {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
  };
  if (!env.DB) {
    return Response.json(
      {
        mode: "stateless-no-db",
        d1Bound: false,
        r2Bound: Boolean(env.TAPE_BUCKET),
        note: "Attach D1 (DB) and R2 (TAPE_BUCKET) in wrangler.jsonc to collect 5-minute point-in-time L2 & resolution tape.",
      },
      { headers: cors }
    );
  }

  const [snapRow, evRow, mapRow, latestRow] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) as count FROM l2_snapshots").first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) as count FROM canonical_events").first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) as count FROM venue_mappings").first<{ count: number }>(),
    env.DB.prepare("SELECT MAX(captured_at) as latest FROM l2_snapshots").first<{ latest: string | null }>(),
  ]);

  return Response.json(
    {
      mode: env.TAPE_BUCKET ? "d1+r2" : "d1-only",
      d1Bound: true,
      r2Bound: Boolean(env.TAPE_BUCKET),
      l2Snapshots: snapRow?.count ?? 0,
      canonicalEvents: evRow?.count ?? 0,
      venueMappings: mapRow?.count ?? 0,
      latestCapturedAt: latestRow?.latest ?? null,
    },
    { headers: cors }
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/tape/stats" && request.method === "GET") {
      return handleTapeStats(env);
    }
    return handler(request);
  },

  async scheduled(
    _controller: { cron?: string; scheduledTime?: number },
    env: WorkerEnv = {},
    ctx?: { waitUntil?: (promise: Promise<unknown>) => void }
  ): Promise<PersistSnapshotResult> {
    const run = async (): Promise<PersistSnapshotResult> => {
      const snapshot = await captureLiveSnapshot(venues, {
        perVenueLimit: 12,
        orderbookLimit: 5,
      });
      return persistSnapshotToCloudflare(snapshot, env);
    };

    const promise = run();
    if (ctx?.waitUntil) {
      ctx.waitUntil(promise);
    }
    return promise;
  },
};
