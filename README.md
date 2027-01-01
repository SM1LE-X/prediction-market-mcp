# prediction-market-mcp

Live **Prediction-Market & Sports Betting MCP Server** for **Polymarket**, **Kalshi**, and **Manifold Markets**. Built on Bun + strict TypeScript with dual transports (`stdio` + Streamable HTTP), 2027 MCP discovery (`/.well-known/mcp/server-card.json`), dynamic resource templates, CLOB microstructure analytics, live price history, multi-venue opportunity scanning, Power/Proportional de-vig, arbitrage math, and correlated portfolio Kelly sizing.

---

## Protocol & Transport Surface

- **Transports**:
  - `stdio` (default): pure JSON-RPC on `stdout`, structured JSON logs strictly on `stderr` (`LOG_LEVEL`).
  - `Streamable HTTP` (`--http --port 3000` or `MCP_TRANSPORT=http`): stateful `POST/GET/DELETE /mcp`, `GET /health`, and `GET /.well-known/mcp/server-card.json`.
- **MCP Primitives**:
  - **9 Tools** with MCP `annotations` (`readOnlyHint: true`, `idempotentHint`, `openWorldHint`) and typed `structuredContent`.
  - **1 Static Resource**: `prediction-market://venues/status` (live 3-venue health, latency ms, TTL/LRU cache metrics).
  - **1 Dynamic Resource Template**: `prediction-market://markets/{venue}/{id}` (direct normalized market lookup by URI).
  - **3 Prompts**: `find_edge`, `analyze_market_liquidity`, `audit_resolution_risk`.

---

## Tool Reference

| Tool | Venue / Scope | What It Returns |
|---|---|---|
| `search_markets` | Polymarket, Kalshi, Manifold | Lean normalized market rows (server-side search recall, category/volume filters, 4 sort modes) |
| `get_market` | Polymarket, Kalshi, Manifold | Full market metadata, implied/American/Decimal odds, CLOB token IDs, and full resolution rules |
| `get_orderbook` | Polymarket, Kalshi, Manifold | Sorted bids/asks, midpoint, spread (bps), cumulative USD depth, imbalance ratio, microprice, and $1k effective spread |
| `simulate_sweep` | Polymarket, Kalshi, Manifold | Live ask-book sweep: exact VWAP, price impact (bps), shares filled, max payout, and unfilled USD |
| `get_price_history` | Polymarket Data API v2, Kalshi Candles, Manifold Bets | Recent trajectory, 1h/24h delta (bps), high/low, realized volatility (bps), and `steamFlag` |
| `scan_opportunities` | All 3 venues | Tightest liquid spreads, Polymarket negRisk Dutch-book overround/underround anomalies, cross-venue divergences (bps), and market-making candidates |
| `devig_odds` | Pure math | Power (Shin-equivalent) & Proportional fair probabilities, book hold %, fair odds, EV% & edge (bps) |
| `compare_markets` | Pure math | Cross-venue or sportsbook arbitrage check, fee-adjusted ROI%, and exact USD hedge stake splits |
| `size_kelly` | Pure math | Single-bet fractional Kelly + seeded Monte Carlo (p10/p50/p90, P(profit), p95 drawdown) **or** correlated multi-bet portfolio Kelly (`bets[]` + `correlation` + exposure cap) |

---

## Measured Benchmarks (`bun run bench`)

Measured live on **Bun 1.4.4 (`linux/x64`)**:

| Benchmark | Throughput / Latency |
|---|---|
| `simulate_sweep` (20-level CLOB book) | **594,354 ops/sec** (`1.68 µs/op`) |
| `size_kelly` portfolio (5 correlated bets) | **361,103 ops/sec** (`2.77 µs/op`) |
| `devig_odds` (Power + Proportional, 2-way) | **206,800 ops/sec** (`4.84 µs/op`) |
| `size_kelly` Monte Carlo (500 paths × 100 bets) | **1,256 ops/sec** (`795.92 µs/op`) |
| Live venue health (Polymarket / Manifold / Kalshi) | **38 ms** / **51 ms** / **1,506 ms** |
| Unified 3-venue search (cold vs. warm TTL cache) | **1,508 ms** cold / **0.18 ms** warm |

---

## Quick Start

```bash
git clone https://github.com/SM1LE-X/prediction-market-mcp.git
cd prediction-market-mcp
bun install
bun run build
```

```bash
bun run start        # stdio (Cursor / Claude Desktop)
bun run start:http   # Streamable HTTP on :3000 (/mcp, /health, /.well-known/mcp/server-card.json)
docker compose up -d # containerized Streamable HTTP
```

### MCP Client Config

**Cursor (`.cursor/mcp.json`) / Claude Desktop:**
```json
{
  "mcpServers": {
    "prediction-market": {
      "command": "bun",
      "args": ["run", "/path/to/prediction-market-mcp/dist/cli.js"],
      "env": { "LOG_LEVEL": "warn" }
    }
  }
}
```

**Streamable HTTP:**
```json
{
  "mcpServers": {
    "prediction-market": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

---

## Verification

```bash
bun run typecheck   # strict tsc --noEmit (0 errors)
bun run build       # bundles dist/cli.js
bun test            # 29 tests / 1,932 assertions (unit + mathematical invariants + live stdio & HTTP E2E)
bun run bench       # reproduces quant & live-venue benchmarks above
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) and [CHANGELOG.md](./CHANGELOG.md).

## License

MIT
