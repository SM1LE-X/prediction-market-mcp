# Architecture

`prediction-market-mcp` is a strict-TypeScript Bun MCP server with two transports, three live venue adapters, a pure-math quant engine, and an in-memory TTL/LRU caching layer.

```mermaid
flowchart LR
  subgraph Clients["MCP Clients"]
    C1["Cursor / Claude Desktop (stdio)"]
    C2["Remote / Web Agents (Streamable HTTP)"]
  end

  subgraph Server["prediction-market-mcp v2.0"]
    T1["StdioServerTransport\n(stdout = JSON-RPC, stderr = logs)"]
    T2["Bun.serve HTTP\n/mcp | /health | /.well-known/mcp/server-card.json"]
    MCP["McpServer\n9 Tools · 2 Resources · 3 Prompts"]
    Q["Quant Engine (src/lib/quant.ts)\nPower/Prop De-Vig · Arb · Sweep VWAP\nMicrostructure · Correlated Portfolio Kelly"]
    VS["VenueService + Opportunity Scanner\n(src/venues/index.ts)"]
    C["TTL/LRU Cache + Resilient HTTP\n(15s markets, 3s books, retry+jitter)"]
  end

  subgraph Upstreams["Live Public Venue APIs"]
    P["Polymarket\nGamma · CLOB · Data API v2"]
    K["Kalshi\nTrade API v2 (Events · Markets · Books · Candles)"]
    M["Manifold Markets\nv0 Search · Markets · Bets"]
  end

  C1 <--> T1 <--> MCP
  C2 <--> T2 <--> MCP
  MCP --> Q
  MCP --> VS --> C
  C --> P
  C --> K
  C --> M
```

## Design Choices

1. **Zero stdout contamination**: `src/lib/logger.ts` writes structured JSON exclusively to `process.stderr`, guaranteeing clean JSON-RPC framing over `stdio`.
2. **Lean list vs. full detail payloads**: `search_markets` omits multi-kilobyte `resolutionRules` text (cutting payload size ~70% for agent context windows); `get_market` and the `prediction-market://markets/{venue}/{id}` resource template return the full rules.
3. **Binary CLOB normalization**: Kalshi reports resting YES bids and resting NO bids (`orderbook_fp`); `normalizeKalshiOrderbook` inverts NO bids at `q` into YES asks at `1 - q` (and vice versa), exposing a uniform bid/ask ladder across venues.
4. **2027 MCP Protocol surface**: Exposes `GET /.well-known/mcp/server-card.json`, tool `annotations`, typed `structuredContent`, and dynamic `ResourceTemplate` URIs.
