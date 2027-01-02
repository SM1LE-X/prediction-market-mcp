<h1 align="center">@sm1le-x/prediction-market-mcp</h1>

<p align="center">
  <a href="https://github.com/SM1LE-X/prediction-market-mcp/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/SM1LE-X/prediction-market-mcp/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/version-3.1.0-10B981?style=flat-square" alt="v3.1.0" />
  <img src="https://img.shields.io/badge/MCP-outputSchema%20%C2%B7%20Stateless-0F172A?style=flat-square" alt="MCP Stateless + outputSchema" />
  <img src="https://img.shields.io/badge/runtime-Node%2020%2B%20%7C%20Bun%20%7C%20CF%20Workers-1E293B?style=flat-square" alt="Node, Bun, CF Workers" />
  <img src="https://img.shields.io/badge/API%20keys-none%20required-10B981?style=flat-square" alt="Zero API Keys" />
</p>

<p align="center">
  <strong>Exact parabolic venue fee curves, live L2 executable net edge, entity-based contract matching, Polymarket whale flow, and correlated Kelly sizing across Polymarket, Kalshi, Limitless, and Manifold.</strong>
</p>

<p align="center">
  <a href="#30-second-quickstart">Quickstart</a> &nbsp;&middot;&nbsp;
  <a href="#deploy-to-cloudflare-workers">Cloudflare Workers</a> &nbsp;&middot;&nbsp;
  <a href="#real-live-output">Live Output</a> &nbsp;&middot;&nbsp;
  <a href="#14-mcp-tools-resources--prompts">14 Tools</a> &nbsp;&middot;&nbsp;
  <a href="#evals--measured-benchmarks">Evals &amp; Benchmarks</a>
</p>

---

## 30-Second Quickstart

Runs on **Node.js 20+**, **Bun 1.2+**, or **Cloudflare Workers**. Zero API keys required.

```bash
git clone https://github.com/SM1LE-X/prediction-market-mcp.git
cd prediction-market-mcp
bun install && bun run build

# 1. Verify all 4 live venues (3 real-money + 1 play-money sentiment)
node dist/cli.js --doctor

# 2. Live 4-venue scan + real $2,500 executable-edge check
node dist/cli.js --demo

# 3. Capture point-in-time L2 & resolution NDJSON tape locally
node dist/cli.js --snapshot --out ./snapshots/tape.ndjson

# 3. Generate MCP client config
node dist/cli.js --init cursor          # or: claude | windsurf | http
node dist/cli.js --init cursor --write  # writes .cursor/mcp.json directly
```

### Connect Your MCP Client

<details open>
<summary><strong>Cursor</strong> (<code>.cursor/mcp.json</code>) &nbsp;·&nbsp; <a href="cursor://anysphere.cursor-deeplink/mcp/install?name=prediction-market&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBzbTFsZS14L3ByZWRpY3Rpb24tbWFya2V0LW1jcCJdfQ%3D%3D">One-Click Cursor Install</a></summary>

```json
{
  "mcpServers": {
    "prediction-market": {
      "command": "node",
      "args": ["/absolute/path/to/prediction-market-mcp/dist/cli.js"],
      "env": { "LOG_LEVEL": "warn" }
    }
  }
}
```
</details>

<details>
<summary><strong>Claude Desktop / Windsurf</strong></summary>

```json
{
  "mcpServers": {
    "prediction-market": {
      "command": "node",
      "args": ["/absolute/path/to/prediction-market-mcp/dist/cli.js"]
    }
  }
}
```
</details>

<details>
<summary><strong>Stateless Streamable HTTP &amp; Docker</strong> (<code>/mcp</code>, <code>/health</code>, <code>/.well-known/mcp/server-card.json</code>)</summary>

```bash
node dist/cli.js --http --port 3000
# or: docker compose up -d
```

```json
{
  "mcpServers": {
    "prediction-market": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```
</details>

---

## Canonical Event Ontology, Resolution-Risk Diff & Point-in-Time L2 Tape (v3.1.0)

Cross-venue arbitrage dies on two hidden risks: **settlement divergence** (e.g. AP media call vs. official inauguration, intraday touch vs. daily close, 48h cutoff gaps) and **un-backfillable L2 history** (no public API lets you replay yesterday's orderbook depth).

- **Deterministic Canonical Event IDs (`src/lib/ontology.ts`)**: Normalizes venue-specific titles and categories into one collision-resistant ID — `evt:<category>:<entity-slug>:<predicate>:<cutoff>:<hash6>` (e.g. `evt:crypto:bitcoin:gte-150k:2027:...`) — identical across Polymarket, Kalshi, and Limitless.
- **Resolution-Risk Diff Engine (`resolution_risk_diff`)**: Audits settlement oracle (UMA vs. CFTC vs. on-chain), primary data source, UTC cutoff delta, trigger/boundary semantics, and void/postponement clauses to emit ONE unambiguous verdict: `IDENTICAL` (`arbSafe: true`), `TIMING_GAP` (`arbSafe: false`), or `DIVERGENCE_TRAP` (`arbSafe: false`).
- **5-Minute Un-Backfillable Tape Pipeline (`src/snapshotter/` + `migrations/0001_init.sql`)**:
  - **Local CLI**: `node dist/cli.js --snapshot [--out path.ndjson]` captures live L2 microstructure, fee bps, canonical IDs, and cross-venue resolution diffs into NDJSON.
  - **Cloudflare Workers Cron**: `scheduled()` runs every 5 minutes (`*/5 * * * *`), writing raw partitioned NDJSON to **R2** (`tape/YYYY/MM/DD/HH/<timestamp>.ndjson`) and structured tables (`canonical_events`, `venue_mappings`, `l2_snapshots`, `resolution_outcomes`) to **D1**, with `GET /tape/stats` status reporting.

## Deploy to Cloudflare Workers

`src/worker.ts` uses a zero-Node-dependency **stateless** Web-Standards Streamable HTTP handler (`wrangler.jsonc` included):

```bash
npx wrangler deploy
# Exposes:
#   POST https://<your-worker>.workers.dev/mcp
#   GET  https://<your-worker>.workers.dev/health
#   GET  https://<your-worker>.workers.dev/.well-known/mcp/server-card.json
```

Official MCP Registry descriptor included at [`server.json`](./server.json) (`io.github.SM1LE-X/prediction-market-mcp`).

---

## Real Live Output

Captured live via `node dist/cli.js --demo` on **Jan 2, 2027 (Node 24.24.0)**:

```text
@sm1le-x/prediction-market-mcp v3.0.0 — live 4-venue showcase (Node 24.24.0)
──────────────────────────────────────────────────────────────────────────────
Scanned 260 live markets (Polymarket · Kalshi · Limitless · Manifold) in 2278ms

1. Tightest Real-Money Spreads:
   [polymarket]  10.3c |  10 bps | 24h $  303,986 | Will JD Vance win the 2028 US Presidential Elec...
   [polymarket]  65.3c |  10 bps | 24h $  215,052 | Brisbane International, Qualification: Rebecca ...
   [polymarket]  33.1c |  10 bps | 24h $  175,176 | Will J.D. Vance win the 2028 Republican preside...

2. Live Executable-Edge Check (polymarket #561229, $2,500 clip @ +300 bps thesis):
   Best Bid/Ask: 0.103 / 0.104 | Microprice: 0.103864 | $1k Eff Spread: 137 bps
   VWAP: 0.117478 | Slippage: +135 bps | Fee: $0 (0 bps) | Net Edge: +165 bps | Max Depth: $5423.62

3. Multi-Outcome Polymarket negRisk Anomalies:
   Presidential Election Winner 2028            | 61 legs | sumYes=0.908 (-920 bps)
   Democratic Presidential Nominee 2028         | 61 legs | sumYes=0.951 (-490 bps)
   Republican Presidential Nominee 2028         | 44 legs | sumYes=0.974 (-260 bps)
──────────────────────────────────────────────────────────────────────────────
```

---

## Ask Your Agent

1. **Real Executable Edge (Book + Fee Curve):**
   > *"Run `executable_edge` on Polymarket #561229 for a $2,500 YES clip assuming a 14% fair probability. Tell me whether it's executable after slippage and fees, and what the max profitable clip size is."*
2. **Whale & Smart-Money Flow:**
   > *"Call `smart_money_flow` on the top Fed rate Polymarket contract and summarize large recent trades, YES vs NO net flow, and top holder concentration."*
3. **Entity-Verified Cross-Venue Match:**
   > *"Use `match_market` on Polymarket #561229 to find counterparts across Kalshi, Limitless, and Manifold, and flag any settlement-date or play-money warnings."*
4. **Correlated Portfolio Kelly:**
   > *"Size 3 correlated NBA legs (correlation 0.45, fair probs 58%/60%/57% vs 50c/52c/50c) on a $10,000 bankroll with half-Kelly capped at 25% total exposure."*

---

## 14 MCP Tools, Resources & Prompts

Built on `@modelcontextprotocol/sdk@1.32.3` (MCP `2025-11-25`). **Every single tool** ships with an explicit Zod `outputSchema`, typed `structuredContent`, and `annotations`.

| Tool | Scope | What It Returns |
|---|---|---|
| `search_markets` | Polymarket, Kalshi, Limitless, Manifold | Lean markets tagged by `currency` (`USD`/`USDC`/`MANA_PLAY_MONEY`) & `role` |
| `get_market` | All 4 venues | Full metadata, odds, CLOB token IDs, and complete resolution rules |
| `get_orderbook` | All 4 venues | L2 bids/asks, spread (bps), depth, imbalance ratio, microprice, $1k eff. spread |
| `simulate_sweep` | All 4 venues | Live ask-book VWAP, slippage (bps), shares filled, max payout, unfilled USD |
| `fee_quote` | All 4 venues | Exact parabolic fee curve (Kalshi `0.07·N·P·(1-P)` ceil-cent, Polymarket Nov 2026 category rates, Limitless `0.03`, Manifold play-money guard) |
| `executable_edge` | All 4 venues | Live L2 sweep + exact fee curve → `executable`, net edge (bps), `maxExecutableUsd`, Kelly stake |
| `match_market` | Cross-venue | Entity-, threshold-, year-, month-, and polarity-aware matcher + `resolutionRiskWarning` |
| `smart_money_flow` | Polymarket Data API v2 | Live `/v2/trades` large trades, YES/NO whale flow direction, and `/v2/holders` concentration |
| `get_price_history` | Polymarket v2, Kalshi Candles, Manifold Bets | Trajectory, 1h/24h delta (bps), high/low, realized vol (bps), `steamFlag` |
| `scan_opportunities` | All 4 venues | Tightest real-money spreads, negRisk Dutch-book anomalies, entity-matched divergences, MM candidates |
| `devig_odds` | Pure math | Power (Shin-equivalent) & Proportional de-vig, hold %, fair odds, EV% & edge bps |
| `compare_markets` | Pure math | Cross-venue/sportsbook arb detection with auto venue fee curves & exact USD hedge splits |
| `size_kelly` | Pure math | Single-bet Monte Carlo Kelly **or** correlated multi-bet portfolio Kelly |

**Resources & Prompts:** `prediction-market://venues/status`, dynamic `prediction-market://markets/{venue}/{id}`, and prompts `find_edge`, `analyze_market_liquidity`, `audit_resolution_risk`.

---

## Evals & Measured Benchmarks

### Software-Factory Evals (`bun run test:evals`)
- **Cross-Venue Matching Eval** (`test/evals/matching.eval.test.ts`): **100% precision, 100% recall, 0 false positives** across year-mismatch, numeric-threshold-mismatch, opposite-polarity, and candidate-confusion traps.
- **Tool Schema Audit** (`test/evals/tool-schema.eval.test.ts`): **13/13 tools** verified with valid JSON `outputSchema`, `readOnlyHint: true`, and concise descriptions (`<= 260 chars`).

### Benchmarks (`bun run bench`, Jan 2, 2027, Bun 1.4.4 `linux/x64`)

| Benchmark | Measured Result |
|---|---|
| `simulate_sweep` (20-level CLOB book) | **685,072 ops/sec** (`1.46 µs/op`) |
| `size_kelly` portfolio (5 correlated bets) | **403,980 ops/sec** (`2.48 µs/op`) |
| `devig_odds` (Power + Proportional, 2-way) | **211,170 ops/sec** (`4.74 µs/op`) |
| `size_kelly` Monte Carlo (500 paths × 100 bets) | **1,351 ops/sec** (`740.16 µs/op`) |
| Live venue health (Polymarket / Limitless / Manifold / Kalshi) | **29 ms** / **36 ms** / **53 ms** / **1,487 ms** |
| Unified 4-venue search (cold) | **1,454 ms** |

---

## Verification

```bash
bun run typecheck   # strict tsc --noEmit (0 errors)
bun run build       # universal Node 20+ / Bun bundle -> dist/cli.js
bun test            # 39 tests / 2,060 assertions (unit + invariants + evals + Node stdio + HTTP + CF Worker)
bun run bench       # reproduces quant & 4-venue benchmarks
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) and [CHANGELOG.md](./CHANGELOG.md). Licensed under [MIT](./LICENSE).
