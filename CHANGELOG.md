# Changelog

## 3.1.0 — 2027-01-02

### Added
- **Deterministic Canonical Event Ontology** (`src/lib/ontology.ts`): generates collision-resistant `canonicalEventId` (`evt:<category>:<entity-slug>:<predicate>:<cutoff>:<hash6>`) that resolves identically across Polymarket, Kalshi, and Limitless; attached to `match_market`, `resolution_risk_diff`, and L2 tape snapshots.
- **Deterministic Resolution-Risk Diff Engine & MCP Tool `resolution_risk_diff`** (`src/lib/resolution-diff.ts`, 14th tool): audits oracle authority, primary data source, UTC cutoff delta, intraday-touch vs. close / `>=` vs. `>` boundaries, and void/postponement clauses, returning `IDENTICAL`, `TIMING_GAP`, or `DIVERGENCE_TRAP` with `arbSafe` and `riskScore` (0–100).
- **Un-Backfillable Point-in-Time L2 & Resolution Snapshotter** (`src/snapshotter/`, `migrations/0001_init.sql`, `src/worker.ts`, `wrangler.jsonc`, `--snapshot` CLI):
  - Cloudflare D1 schema (`canonical_events`, `venue_mappings`, `l2_snapshots`, `resolution_outcomes`) and R2 partitioned raw NDJSON writer (`tape/YYYY/MM/DD/HH/<timestamp>.ndjson`).
  - Cloudflare Workers `scheduled()` 5-minute cron handler + `GET /tape/stats` (gracefully degrades when D1/R2 are unbound so stateless `POST /mcp` needs zero bindings).
  - Local CLI capture: `node dist/cli.js --snapshot [--out <path>]`.
- **Software-Factory Evals & Tests**: added `test/evals/resolution-diff.eval.test.ts` (8/8 real-world settlement traps, 100% accuracy), `test/unit/ontology.test.ts`, and Cloudflare Workers `scheduled()` mocked D1+R2 E2E test; updated `test/evals/tool-schema.eval.test.ts` to audit all 14 tools.

### Fixed
- **Limitless Exchange** (`src/venues/limitless.ts`): clamped `/markets/active` query limit to `25` to match live API maximum and eliminate HTTP 400 warnings on wider scans.

## 3.0.0 — 2027-01-02

### Added
- **Package & MCP Registry**: renamed to `@sm1le-x/prediction-market-mcp` (`publishConfig.access = "public"`) and added `server.json` (`io.github.SM1LE-X/prediction-market-mcp`).
- **4th Live Venue — Limitless Exchange** (`src/venues/limitless.ts`): live Base CLOB markets + orderbook (with 6-decimal USDC micro-unit share normalization).
- **Exact Venue Fee Curves + `fee_quote` + `executable_edge`** (`src/lib/fees.ts`): Kalshi `ceil_cent(0.07·N·P·(1-P))`, Polymarket Nov 2026 category curve, Limitless `0.03` curve, and strict `MANA_PLAY_MONEY` separation for Manifold.
- **Entity-Based Cross-Venue Matcher + `match_market`** (`src/lib/matcher.ts`): extracts entities, numeric thresholds, years, months, and polarity; rejects false-positive traps; emits `resolutionRiskWarning`.
- **Polymarket Data API v2 `smart_money_flow`**: live `/v2/trades` whale flow direction and `/v2/holders` concentration.
- **Stateless Cloudflare Workers Remote MCP** (`src/worker.ts`, `wrangler.jsonc`, `src/transports/web-handler.ts`) with zero Node-only imports in the worker bundle.
- **Explicit Zod `outputSchema`** on all 13 tools + software-factory evals (`test/evals/matching.eval.test.ts`, `test/evals/tool-schema.eval.test.ts`) and Worker E2E (`test/e2e/worker.e2e.test.ts`).
- **Cult Geometric Emblem** in `assets/hero.svg`.

## 2.1.0 — 2027-01-02
- Universal Node 20+ & Bun HTTP adapter, `--doctor` / `--demo` / `--init` CLI commands, landing-page README.

## 2.0.0 — 2027-01-01
- Manifold adapter, `get_price_history`, `scan_opportunities`, correlated portfolio Kelly, CLOB microstructure, server card, resource templates, invariants, `bun run bench`.

## 1.0.0 — 2027-01-01
- Initial release with Polymarket + Kalshi adapters, 7 MCP tools, `stdio` + Streamable HTTP transports, CI, and Dockerfile.
