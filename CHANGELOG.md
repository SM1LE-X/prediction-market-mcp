# Changelog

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
