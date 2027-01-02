# Architecture (v3.0.0)

`@sm1le-x/prediction-market-mcp` separates pure math, venue fee curves, entity matching, and Web-Standards stateless MCP transport so the exact same codebase runs over `stdio` (Node 20+ / Bun), local/Docker HTTP, and **Cloudflare Workers**.

```mermaid
flowchart LR
  C1["Cursor / Claude / Windsurf (stdio)"] <--> T1["StdioServerTransport"]
  C2["Remote / Web Agents (HTTP)"] <--> T2["Stateless Web Handler\nNode HTTP · Docker · Cloudflare Workers\n/mcp · /health · /.well-known/mcp/server-card.json"]
  T1 <--> MCP["McpServer v3.0\n13 Tools (outputSchema) · 2 Resources · 3 Prompts"]
  T2 <--> MCP
  MCP --> Q["Quant & Fee Engine\nfees.ts · quant.ts · matcher.ts"]
  MCP --> VS["VenueService (4 Live Venues)\nTTL/LRU Cache · Retry+Jitter"]
  VS --> P["Polymarket (Gamma · CLOB · Data API v2)"]
  VS --> K["Kalshi (Trade API v2)"]
  VS --> L["Limitless Exchange (Base CLOB)"]
  VS --> M["Manifold (Play-Money Sentiment)"]
```

## v3.1.0 Compounding-Moat Layer
- `src/lib/ontology.ts`: Pure-JS deterministic Canonical Event ID generator (`evt:<category>:<entity>:<predicate>:<cutoff>:<hash6>`), shared across `match_market`, `resolution_risk_diff`, and the tape snapshotter.
- `src/lib/resolution-diff.ts`: Deterministic 5-dimension settlement rule diff engine (oracle, primary source, cutoff delta, trigger/boundary, void/tie handling) emitting `IDENTICAL | TIMING_GAP | DIVERGENCE_TRAP`.
- `src/snapshotter/` + `migrations/0001_init.sql`: Point-in-time L2 microstructure & matched-pair snapshotter supporting local NDJSON (`--snapshot`) and Cloudflare Workers 5-minute `scheduled()` cron persisting to D1 + R2 (`tape/YYYY/MM/DD/HH/<ts>.ndjson`), plus `GET /tape/stats`.
