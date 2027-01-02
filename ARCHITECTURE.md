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
