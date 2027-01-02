import type { NormalizedMarket, NormalizedOrderbook, RealMoneyVenueId } from "../types.js";
import { VenueService } from "../venues/index.js";
import { quoteVenueFee } from "../lib/fees.js";
import { evaluateMarketMatch } from "../lib/matcher.js";
import { canonicalizeMarket } from "../lib/ontology.js";
import { diffResolutionRisk, type ResolutionVerdict } from "../lib/resolution-diff.js";
import { round } from "../lib/quant.js";
import type { D1PreparedStatementLike, WorkerEnv } from "./types.js";

export interface CanonicalEventRow {
  canonical_event_id: string;
  category: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface VenueMappingRow {
  canonical_event_id: string;
  venue: RealMoneyVenueId;
  market_id: string;
  slug: string;
  cutoff_iso: string | null;
  resolution_verdict: ResolutionVerdict | null;
  updated_at: string;
}

export interface L2SnapshotRow {
  captured_at: string;
  canonical_event_id: string;
  venue: RealMoneyVenueId;
  market_id: string;
  mid: number | null;
  best_bid: number | null;
  best_ask: number | null;
  spread_bps: number | null;
  microprice: number | null;
  imbalance_ratio: number | null;
  effective_spread_1k_bps: number | null;
  bid_depth_usd: number;
  ask_depth_usd: number;
  fee_bps: number | null;
  volume_24h_usd: number;
}

export interface MatchedPairSnapshot {
  captured_at: string;
  canonical_event_id: string;
  venueA: RealMoneyVenueId;
  marketIdA: string;
  venueB: RealMoneyVenueId;
  marketIdB: string;
  confidence: number;
  priceDivergenceBps: number;
  resolutionVerdict: ResolutionVerdict;
  arbSafe: boolean;
  riskScore: number;
  cutoffDeltaHours: number | null;
}

export interface LiveSnapshotBundle {
  capturedAt: string;
  canonicalEvents: CanonicalEventRow[];
  venueMappings: VenueMappingRow[];
  l2Snapshots: L2SnapshotRow[];
  matchedPairs: MatchedPairSnapshot[];
  ndjson: string;
  stats: {
    marketsScanned: number;
    l2BooksCaptured: number;
    canonicalEventsCount: number;
    matchedPairsCount: number;
    venuesCaptured: RealMoneyVenueId[];
    warnings: string[];
  };
}

export interface CaptureOptions {
  /** Number of top liquid markets to fetch per real-money venue (default 15) */
  perVenueLimit?: number;
  /** Number of L2 orderbooks to fetch per venue (default 5) */
  orderbookLimit?: number;
}

const REAL_MONEY_VENUES: RealMoneyVenueId[] = ["polymarket", "kalshi", "limitless"];

/**
 * Partition key for R2 raw NDJSON tape:
 * tape/YYYY/MM/DD/HH/<timestamp>.ndjson
 */
export function formatTapeKey(capturedAtIso: string): string {
  const d = new Date(capturedAtIso);
  const yyyy = d.getUTCFullYear().toString().padStart(4, "0");
  const mm = (d.getUTCMonth() + 1).toString().padStart(2, "0");
  const dd = d.getUTCDate().toString().padStart(2, "0");
  const hh = d.getUTCHours().toString().padStart(2, "0");
  const safeTs = capturedAtIso.replace(/[:.]/g, "-");
  return `tape/${yyyy}/${mm}/${dd}/${hh}/${safeTs}.ndjson`;
}

/**
 * Runs one live point-in-time snapshot across Polymarket, Kalshi, and Limitless:
 * top liquid markets + L2 orderbook microstructure + deterministic canonicalEventId + cross-venue resolution diffs.
 */
export async function captureLiveSnapshot(
  venues: VenueService,
  options: CaptureOptions = {}
): Promise<LiveSnapshotBundle> {
  const perVenueLimit = Math.max(1, Math.min(50, options.perVenueLimit ?? 15));
  const orderbookLimit = Math.max(1, Math.min(15, options.orderbookLimit ?? 5));
  const capturedAt = new Date().toISOString();
  const warnings: string[] = [];

  const venueResults = await Promise.all(
    REAL_MONEY_VENUES.map(async (venue) => {
      try {
        const res = await venues.searchMarkets({
          venue,
          sort: "volume24h",
          limit: perVenueLimit,
        });
        warnings.push(...res.warnings);
        return { venue, markets: res.markets };
      } catch (err) {
        warnings.push(`${venue}: ${err instanceof Error ? err.message : String(err)}`);
        return { venue, markets: [] as NormalizedMarket[] };
      }
    })
  );

  const allMarkets: Array<{ market: NormalizedMarket; canonicalEventId: string; category: string }> = [];
  const canonicalEventMap = new Map<string, CanonicalEventRow>();
  const venueMappingMap = new Map<string, VenueMappingRow>();

  for (const { venue, markets } of venueResults) {
    for (const m of markets) {
      const fp = canonicalizeMarket(m);
      allMarkets.push({ market: m, canonicalEventId: fp.canonicalEventId, category: fp.category });
      if (!canonicalEventMap.has(fp.canonicalEventId)) {
        canonicalEventMap.set(fp.canonicalEventId, {
          canonical_event_id: fp.canonicalEventId,
          category: fp.category,
          title: m.question,
          created_at: capturedAt,
          updated_at: capturedAt,
        });
      }
      const mapKey = `${fp.canonicalEventId}|${venue}|${m.id}`;
      venueMappingMap.set(mapKey, {
        canonical_event_id: fp.canonicalEventId,
        venue,
        market_id: m.id,
        slug: m.slug,
        cutoff_iso: m.closeTime,
        resolution_verdict: null,
        updated_at: capturedAt,
      });
    }
  }

  // Fetch live L2 orderbooks for top liquid markets per venue
  const bookTargets: Array<{ market: NormalizedMarket; canonicalEventId: string }> = [];
  for (const { markets } of venueResults) {
    for (const m of markets.slice(0, orderbookLimit)) {
      const fp = canonicalizeMarket(m);
      bookTargets.push({ market: m, canonicalEventId: fp.canonicalEventId });
    }
  }

  const l2Snapshots: L2SnapshotRow[] = [];
  const bookResults = await Promise.allSettled(
    bookTargets.map(async ({ market, canonicalEventId }) => {
      const ob: NormalizedOrderbook = await venues.getOrderbook(market.venue, market.id, "yes");
      const mid = ob.midpoint ?? market.outcomes[0]?.price ?? null;
      let feeBps: number | null = null;
      if (mid !== null && mid > 0.001 && mid < 0.999) {
        try {
          feeBps = quoteVenueFee({
            venue: market.venue,
            category: market.category,
            price: mid,
            shares: 100,
          }).feeBps;
        } catch {
          feeBps = null;
        }
      }
      const row: L2SnapshotRow = {
        captured_at: capturedAt,
        canonical_event_id: canonicalEventId,
        venue: market.venue as RealMoneyVenueId,
        market_id: market.id,
        mid: mid !== null ? round(mid, 6) : null,
        best_bid: ob.bestBid !== null ? round(ob.bestBid, 6) : null,
        best_ask: ob.bestAsk !== null ? round(ob.bestAsk, 6) : null,
        spread_bps: ob.spreadBps !== null ? round(ob.spreadBps, 2) : null,
        microprice: ob.microstructure.microprice !== null ? round(ob.microstructure.microprice, 6) : null,
        imbalance_ratio: ob.microstructure.imbalanceRatio !== null ? round(ob.microstructure.imbalanceRatio, 4) : null,
        effective_spread_1k_bps:
          ob.microstructure.effectiveSpread1kBps !== null ? round(ob.microstructure.effectiveSpread1kBps, 2) : null,
        bid_depth_usd: round(ob.totalBidDepthUsd, 2),
        ask_depth_usd: round(ob.totalAskDepthUsd, 2),
        fee_bps: feeBps !== null ? round(feeBps, 2) : null,
        volume_24h_usd: round(market.volume24h, 2),
      };
      return row;
    })
  );

  for (const r of bookResults) {
    if (r.status === "fulfilled") {
      l2Snapshots.push(r.value);
    }
  }

  // Cross-venue matching + deterministic resolution-risk diff on matched pairs
  const matchedPairs: MatchedPairSnapshot[] = [];
  for (let i = 0; i < allMarkets.length; i++) {
    for (let j = i + 1; j < allMarkets.length; j++) {
      const a = allMarkets[i]!;
      const b = allMarkets[j]!;
      if (a.market.venue === b.market.venue) continue;
      const evalMatch = evaluateMarketMatch(a.market, b.market);
      if (!evalMatch.matched) continue;
      const resDiff = diffResolutionRisk(
        {
          venue: a.market.venue,
          marketId: a.market.id,
          question: a.market.question,
          category: a.market.category,
          resolutionRules: a.market.resolutionRules,
          resolutionSource: a.market.resolutionSource,
          closeTime: a.market.closeTime,
        },
        {
          venue: b.market.venue,
          marketId: b.market.id,
          question: b.market.question,
          category: b.market.category,
          resolutionRules: b.market.resolutionRules,
          resolutionSource: b.market.resolutionSource,
          closeTime: b.market.closeTime,
        }
      );

      matchedPairs.push({
        captured_at: capturedAt,
        canonical_event_id: a.canonicalEventId,
        venueA: a.market.venue as RealMoneyVenueId,
        marketIdA: a.market.id,
        venueB: b.market.venue as RealMoneyVenueId,
        marketIdB: b.market.id,
        confidence: evalMatch.confidence,
        priceDivergenceBps: evalMatch.priceDivergenceBps,
        resolutionVerdict: resDiff.verdict,
        arbSafe: resDiff.arbSafe,
        riskScore: resDiff.riskScore,
        cutoffDeltaHours: resDiff.cutoffDeltaHours,
      });

      const keyA = `${a.canonicalEventId}|${a.market.venue}|${a.market.id}`;
      const keyB = `${b.canonicalEventId}|${b.market.venue}|${b.market.id}`;
      const mapA = venueMappingMap.get(keyA);
      const mapB = venueMappingMap.get(keyB);
      if (mapA) mapA.resolution_verdict = resDiff.verdict;
      if (mapB) mapB.resolution_verdict = resDiff.verdict;
    }
  }

  const canonicalEvents = Array.from(canonicalEventMap.values());
  const venueMappings = Array.from(venueMappingMap.values());

  // Build NDJSON tape lines
  const lines: string[] = [];
  for (const row of l2Snapshots) {
    lines.push(JSON.stringify({ type: "l2_snapshot", ...row }));
  }
  for (const pair of matchedPairs) {
    lines.push(JSON.stringify({ type: "matched_pair", ...pair }));
  }
  if (lines.length === 0) {
    lines.push(JSON.stringify({ type: "heartbeat", captured_at: capturedAt, warnings }));
  }

  const venuesCaptured = Array.from(new Set(l2Snapshots.map((s) => s.venue)));

  return {
    capturedAt,
    canonicalEvents,
    venueMappings,
    l2Snapshots,
    matchedPairs,
    ndjson: lines.join("\n") + "\n",
    stats: {
      marketsScanned: allMarkets.length,
      l2BooksCaptured: l2Snapshots.length,
      canonicalEventsCount: canonicalEvents.length,
      matchedPairsCount: matchedPairs.length,
      venuesCaptured,
      warnings,
    },
  };
}

export interface PersistSnapshotResult {
  mode: "d1+r2" | "d1-only" | "r2-only" | "stateless-no-storage";
  r2Key: string | null;
  d1StatementsExecuted: number;
  l2RowsWritten: number;
  canonicalEventsWritten: number;
  venueMappingsWritten: number;
}

/**
 * Persists a captured snapshot bundle to Cloudflare D1 (structured tables) and R2 (raw NDJSON tape).
 * Gracefully degrades when neither or only one binding is attached.
 */
export async function persistSnapshotToCloudflare(
  snapshot: LiveSnapshotBundle,
  env: WorkerEnv = {}
): Promise<PersistSnapshotResult> {
  let r2Key: string | null = null;
  let d1StatementsExecuted = 0;

  if (env.TAPE_BUCKET) {
    r2Key = formatTapeKey(snapshot.capturedAt);
    await env.TAPE_BUCKET.put(r2Key, snapshot.ndjson, {
      httpMetadata: { contentType: "application/x-ndjson" },
      customMetadata: {
        capturedAt: snapshot.capturedAt,
        l2BooksCaptured: String(snapshot.stats.l2BooksCaptured),
        matchedPairsCount: String(snapshot.stats.matchedPairsCount),
      },
    });
  }

  if (env.DB) {
    const stmts: D1PreparedStatementLike[] = [];

    for (const ev of snapshot.canonicalEvents) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO canonical_events (canonical_event_id, category, title, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5)
           ON CONFLICT(canonical_event_id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`
        ).bind(ev.canonical_event_id, ev.category, ev.title, ev.created_at, ev.updated_at)
      );
    }

    for (const vm of snapshot.venueMappings) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO venue_mappings (canonical_event_id, venue, market_id, slug, cutoff_iso, resolution_verdict, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT(canonical_event_id, venue, market_id) DO UPDATE SET
             slug = excluded.slug,
             cutoff_iso = excluded.cutoff_iso,
             resolution_verdict = COALESCE(excluded.resolution_verdict, venue_mappings.resolution_verdict),
             updated_at = excluded.updated_at`
        ).bind(
          vm.canonical_event_id,
          vm.venue,
          vm.market_id,
          vm.slug,
          vm.cutoff_iso,
          vm.resolution_verdict,
          vm.updated_at
        )
      );
    }

    for (const snap of snapshot.l2Snapshots) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO l2_snapshots (
            captured_at, canonical_event_id, venue, market_id,
            mid, best_bid, best_ask, spread_bps, microprice, imbalance_ratio,
            effective_spread_1k_bps, bid_depth_usd, ask_depth_usd, fee_bps, volume_24h_usd
          ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`
        ).bind(
          snap.captured_at,
          snap.canonical_event_id,
          snap.venue,
          snap.market_id,
          snap.mid,
          snap.best_bid,
          snap.best_ask,
          snap.spread_bps,
          snap.microprice,
          snap.imbalance_ratio,
          snap.effective_spread_1k_bps,
          snap.bid_depth_usd,
          snap.ask_depth_usd,
          snap.fee_bps,
          snap.volume_24h_usd
        )
      );
    }

    if (stmts.length > 0) {
      // Chunk batches to stay well within D1 batch limits
      const CHUNK = 50;
      for (let i = 0; i < stmts.length; i += CHUNK) {
        await env.DB.batch(stmts.slice(i, i + CHUNK));
      }
      d1StatementsExecuted = stmts.length;
    }
  }

  const mode =
    env.DB && env.TAPE_BUCKET
      ? "d1+r2"
      : env.DB
        ? "d1-only"
        : env.TAPE_BUCKET
          ? "r2-only"
          : "stateless-no-storage";

  return {
    mode,
    r2Key,
    d1StatementsExecuted,
    l2RowsWritten: env.DB ? snapshot.l2Snapshots.length : 0,
    canonicalEventsWritten: env.DB ? snapshot.canonicalEvents.length : 0,
    venueMappingsWritten: env.DB ? snapshot.venueMappings.length : 0,
  };
}
