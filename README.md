# prediction-market-mcp

Production-grade **Prediction-Market & Sports Betting MCP Server** with live **Polymarket** (Gamma + CLOB) and **Kalshi** (Trade API v2) adapters, real-time orderbook sweep simulation, Power/Proportional de-vig math, cross-venue arbitrage detection, and fractional Kelly + Monte Carlo bankroll sizing.

Supports both **stdio** (Cursor, Claude Desktop, local MCP hosts) and **Streamable HTTP** (`/mcp` + `/health`, Docker-ready) transports.

## Features

- **Dual Transports**:
  - `stdio` (default) — 100% clean JSON-RPC `stdout`, structured JSON logs strictly on `stderr`.
  - `Streamable HTTP` (`--http --port 3000` or `MCP_TRANSPORT=http`) — stateful `/mcp` sessions + `GET /health`.
- **Live Multi-Venue Adapters**:
  - **Polymarket**: Gamma API (`/markets`) + CLOB API (`/book`).
  - **Kalshi**: Trade API v2 (`/events`, `/markets/{ticker}`, `/markets/{ticker}/orderbook` with automatic binary YES/NO book inversion).
  - Resilient HTTP client with `AbortController` timeouts, exponential backoff + jitter retries on `429`/`5xx`, and in-memory TTL/LRU caching (15s market lists, 3s orderbooks).
- **7 Production MCP Tools**, **1 Live Status Resource**, and **3 Desk Prompts**.

---

## Quick Start

```bash
git clone https://github.com/SM1LE-X/prediction-market-mcp.git
cd prediction-market-mcp
bun install
bun run build
```

### Run over stdio (default)
```bash
bun run start
```

### Run over Streamable HTTP
```bash
bun run start:http
# MCP endpoint: http://127.0.0.1:3000/mcp
# Health check: http://127.0.0.1:3000/health
```

### Run with Docker
```bash
docker build -t prediction-market-mcp .
docker run -p 3000:3000 prediction-market-mcp
```

---

## MCP Client Configuration

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "prediction-market": {
      "command": "bun",
      "args": ["run", "/path/to/prediction-market-mcp/dist/cli.js"],
      "env": {
        "LOG_LEVEL": "warn"
      }
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "prediction-market": {
      "command": "bun",
      "args": ["run", "/path/to/prediction-market-mcp/dist/cli.js"]
    }
  }
}
```

### Streamable HTTP Client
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

## Tool Reference

| Tool | Purpose | Key Inputs |
|---|---|---|
| `search_markets` | Unified live search across Polymarket & Kalshi | `venue`, `query`, `category`, `minVolume24h`, `sort`, `limit` |
| `get_market` | Detailed single-market lookup with odds, rules & token IDs | `venue`, `id` |
| `get_orderbook` | Live CLOB bids/asks, midpoint, spread (bps) & cumulative USD depth | `venue`, `market_id`, `outcome`, `depth` |
| `simulate_sweep` | Live ask-book sweep returning VWAP, price impact (bps), shares & unfilled USD | `venue`, `market_id`, `side`, `usd_size` |
| `devig_odds` | Power (Shin-equivalent) & Proportional de-vig, hold %, fair odds, EV% & edge (bps) | `odds`, `format`, `labels`, `target_market_price` |
| `compare_markets` | Cross-venue or sportsbook arbitrage detection, fee-adjusted ROI% & exact USD hedge split | `venue_a_yes`, `venue_b_yes` or `sportsbook_odds`, `total_stake_usd` |
| `size_kelly` | Fractional Kelly stake + seeded Monte Carlo (p10/p50/p90, P(profit), p95 max drawdown) | `bankroll_usd`, `fair_probability`, `market_price` or `odds`, `kelly_fraction` |

### Resources & Prompts
- **Resource**: `prediction-market://venues/status` — live upstream health, latency (ms), and LRU cache hit/miss stats.
- **Prompts**: `find_edge`, `analyze_market_liquidity`, `audit_resolution_risk`.

---

## Development & Verification

```bash
bun run typecheck   # strict TypeScript check (0 errors)
bun run build       # bundle dist/cli.js
bun test            # unit tests + live stdio & Streamable HTTP MCP E2E tests
```

## License

MIT
