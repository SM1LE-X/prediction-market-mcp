<p align="center">
  <img src="./assets/hero.svg" alt="prediction-market-mcp — Live Prediction-Market &amp; Sports Betting MCP Server" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/SM1LE-X/prediction-market-mcp/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/SM1LE-X/prediction-market-mcp/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/MCP-2027%20Server%20Card-10B981?style=flat-square" alt="MCP 2027" />
  <img src="https://img.shields.io/badge/runtime-Node%2020%2B%20%7C%20Bun-0F172A?style=flat-square" alt="Node 20+ & Bun" />
  <img src="https://img.shields.io/badge/venues-Polymarket%20%C2%B7%20Kalshi%20%C2%B7%20Manifold-1E293B?style=flat-square" alt="3 Live Venues" />
  <img src="https://img.shields.io/badge/API%20keys-none%20required-10B981?style=flat-square" alt="Zero API Keys" />
</p>

<p align="center">
  <strong>Give any AI agent live prediction-market orderbooks, execution slippage, sportsbook de-vig, cross-venue arbitrage, and correlated Kelly sizing — with zero API keys.</strong>
</p>

<p align="center">
  <a href="#30-second-quickstart">Quickstart</a> &nbsp;&middot;&nbsp;
  <a href="#real-live-output">Live Output</a> &nbsp;&middot;&nbsp;
  <a href="#ask-your-agent">Ask Your Agent</a> &nbsp;&middot;&nbsp;
  <a href="#mcp-tools-resources--prompts">Tools</a> &nbsp;&middot;&nbsp;
  <a href="#architecture">Architecture</a> &nbsp;&middot;&nbsp;
  <a href="#measured-benchmarks">Benchmarks</a>
</p>

---

## 30-Second Quickstart

Runs on **Node.js 20+** or **Bun 1.2+**. No API keys or accounts required.

```bash
git clone https://github.com/SM1LE-X/prediction-market-mcp.git
cd prediction-market-mcp
bun install && bun run build

# 1. Verify all 3 live venue APIs
node dist/cli.js --doctor

# 2. See live markets, a real $2,500 CLOB sweep, and negRisk anomalies in your terminal
node dist/cli.js --demo

# 3. Print (or write) your MCP client config
node dist/cli.js --init cursor          # or: --init claude | --init windsurf | --init http
node dist/cli.js --init cursor --write  # writes .cursor/mcp.json directly
```

### Connect Your MCP Client

<details open>
<summary><strong>Cursor</strong> (<code>.cursor/mcp.json</code>)</summary>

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
<summary><strong>Claude Desktop</strong> (<code>claude_desktop_config.json</code>)</summary>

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
<summary><strong>Windsurf</strong> (<code>~/.codeium/windsurf/mcp_config.json</code>)</summary>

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
<summary><strong>Streamable HTTP &amp; Docker</strong> (<code>/mcp</code>, <code>/health</code>, <code>/.well-known/mcp/server-card.json</code>)</summary>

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

## Real Live Output

Captured live via `node dist/cli.js --demo` on **Jan 2, 2027 (Node 24.24.0)**:

```text
prediction-market-mcp v2.1.0 — live 3-venue showcase (Node 24.24.0)
──────────────────────────────────────────────────────────────────────────
Scanned 260 live markets across Polymarket, Kalshi & Manifold in 1803ms

1. Tightest Liquid Markets:
   [polymarket]  33.1c |  10 bps | 24h $  175,176 | Will J.D. Vance win the 2028 Republican president...
   [polymarket]  48.1c |  10 bps | 24h $  164,562 | Will Marine Le Pen win the 2027 French presidenti...
   [polymarket]  24.3c |  10 bps | 24h $  109,388 | Will Marco Rubio win the 2028 Republican presiden...

2. Live CLOB $2,500 Sweep (polymarket #561974):
   Best Bid/Ask: 0.33 / 0.331 | Microprice: 0.330668 | Imbalance: -0.9621
   $2,500 Sweep: VWAP 0.332567 | Impact: +16 bps | Shares: 7517.2762 | Unfilled: $0

3. Multi-Outcome Polymarket negRisk Anomalies:
   Presidential Election Winner 2028            | 61 legs | sumYes=0.914 (-860 bps)
   Democratic Presidential Nominee 2028         | 61 legs | sumYes=0.946 (-540 bps)
   Republican Presidential Nominee 2028         | 44 legs | sumYes=0.974 (-265 bps)
──────────────────────────────────────────────────────────────────────────
```

---

## Ask Your Agent

Once connected in Cursor or Claude, try pasting any of these directly:

1. **Execution & Slippage Audit**
   > *"Find the most liquid Fed rate market on Polymarket, check its live orderbook microstructure, and simulate sweeping $500, $2,500, and $10,000 on YES."*
2. **Sharp Sportsbook De-Vig vs. Prediction Market**
   > *"A sharp sportsbook has -135 / +115 on this NBA game while Polymarket trades YES at 53¢. De-vig the line with the Power method, calculate my exact EV% and edge in bps, and check if there's a cross-venue arb."*
3. **Multi-Venue Opportunity Scan**
   > *"Run `scan_opportunities` across Polymarket, Kalshi, and Manifold and flag any multi-outcome negRisk Dutch-book anomalies or cross-venue divergences above 200 bps."*
4. **Correlated Portfolio Bankroll Sizing**
   > *"I have a $10,000 bankroll and want to bet 3 correlated NBA props (correlation 0.45) with fair probs 58%, 60%, and 57% priced at 50¢, 52¢, and 50¢. Size them with half-Kelly capped at 25% total exposure."*

---

## MCP Tools, Resources & Prompts

Every tool ships with MCP `annotations` (`readOnlyHint: true`, `idempotentHint`, `openWorldHint`) and typed `structuredContent`.

| Tool | Scope | What It Returns |
|---|---|---|
| `search_markets` | Polymarket, Kalshi, Manifold | Lean normalized markets (server-side recall, category/volume filters, 4 sort modes) |
| `get_market` | Polymarket, Kalshi, Manifold | Full market metadata, implied/American/Decimal odds, CLOB token IDs, and full resolution rules |
| `get_orderbook` | Polymarket, Kalshi, Manifold | Sorted bids/asks, midpoint, spread (bps), cumulative USD depth, imbalance ratio, microprice, and $1k effective spread |
| `simulate_sweep` | Polymarket, Kalshi, Manifold | Live ask-book sweep: exact VWAP, price impact (bps), shares filled, max payout, and unfilled USD |
| `get_price_history` | Polymarket Data API v2, Kalshi Candles, Manifold Bets | Recent trajectory, 1h/24h delta (bps), high/low, realized volatility (bps), and `steamFlag` |
| `scan_opportunities` | All 3 venues | Tightest liquid spreads, Polymarket negRisk Dutch-book anomalies, cross-venue divergences (bps), and market-making candidates |
| `devig_odds` | Pure math | Power (Shin-equivalent) & Proportional fair probabilities, hold %, fair odds, EV% & edge (bps) |
| `compare_markets` | Pure math | Cross-venue or sportsbook arbitrage detection, fee-adjusted ROI%, and exact USD hedge stake splits |
| `size_kelly` | Pure math | Single-bet fractional Kelly + seeded Monte Carlo (p10/p50/p90, P(profit), p95 drawdown) **or** correlated multi-bet portfolio Kelly |

**Resources & Prompts:**
- **Static Resource:** `prediction-market://venues/status` — live 3-venue health, latency (ms), and TTL/LRU cache metrics.
- **Dynamic Resource Template:** `prediction-market://markets/{venue}/{id}` — read normalized market state directly by URI.
- **Prompts:** `find_edge`, `analyze_market_liquidity`, `audit_resolution_risk`.
- **2027 Discovery Card (HTTP mode):** `GET /.well-known/mcp/server-card.json`.

---

## Architecture

```mermaid
flowchart LR
  C1["Cursor / Claude / Windsurf (stdio)"] <--> T1["StdioServerTransport"]
  C2["Remote / Web Agents (HTTP)"] <--> T2["Universal node:http\n/mcp · /health · /.well-known/mcp/server-card.json"]
  T1 <--> MCP["McpServer v2.1\n9 Tools · 2 Resources · 3 Prompts"]
  T2 <--> MCP
  MCP --> Q["Quant Engine\nDe-Vig · Arb · Sweep VWAP\nMicrostructure · Correlated Kelly"]
  MCP --> VS["VenueService + Scanner\nTTL/LRU Cache · Retry+Jitter"]
  VS --> P["Polymarket (Gamma · CLOB · Data API v2)"]
  VS --> K["Kalshi (Trade API v2)"]
  VS --> M["Manifold (v0 API)"]
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for full details.

---

## Measured Benchmarks

Reproduced live via `bun run bench` on **Jan 2, 2027** (Bun 1.4.4, `linux/x64`):

| Benchmark | Measured Result |
|---|---|
| `simulate_sweep` (20-level CLOB book) | **476,770 ops/sec** (`2.10 µs/op`) |
| `size_kelly` portfolio (5 correlated bets) | **394,352 ops/sec** (`2.54 µs/op`) |
| `devig_odds` (Power + Proportional, 2-way) | **194,481 ops/sec** (`5.14 µs/op`) |
| `size_kelly` Monte Carlo (500 paths × 100 bets) | **1,335 ops/sec** (`748.96 µs/op`) |
| Live venue health (Polymarket / Manifold / Kalshi) | **33 ms** / **91 ms** / **1,725 ms** |
| Unified 3-venue search (cold vs. warm TTL cache) | **1,463 ms** cold / **0.11 ms** warm |

---

## Development & Verification

```bash
bun run typecheck   # strict tsc --noEmit (0 errors)
bun run build       # universal Node 20+ / Bun bundle -> dist/cli.js
bun test            # 29 tests / 1,936 assertions (unit + invariants + live Node.js stdio & HTTP E2E)
bun run bench       # reproduces quant & live-venue benchmarks above
```

See [CHANGELOG.md](./CHANGELOG.md). Licensed under [MIT](./LICENSE).
