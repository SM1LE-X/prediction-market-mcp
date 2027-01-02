# Changelog

## 2.1.0 — 2027-01-02

### Added
- **Universal Node.js 20+ & Bun runtime support**: replaced Bun-only `Bun.serve` with a universal `node:http` Web-Standards adapter in `src/transports/http.ts` and switched the build target to `--target node` (`#!/usr/bin/env node`).
- **Zero-friction CLI commands**: `--doctor` (live 3-venue health & latency check), `--demo` (live 5-second market, CLOB sweep & negRisk showcase), and `--init [cursor|claude|windsurf|http] [--write]`.
- **Flagship landing-page `README.md`** with minimalist dark SVG hero banner (`assets/hero.svg`), 30-second quickstart, dated live terminal output, "Ask Your Agent" prompts, and Mermaid architecture diagram.

### Verified
- All 9 MCP tools, both resources (static + dynamic template), all 3 prompts, and Streamable HTTP (`/mcp`, `/health`, `/.well-known/mcp/server-card.json`) tested live under both **Node 24.24.0** and **Bun 1.4.4**.

## 2.0.0 — 2027-01-01
- Added Manifold Markets live adapter, `get_price_history`, `scan_opportunities`, correlated portfolio Kelly, CLOB microstructure metrics, 2027 MCP server card, dynamic resource template, mathematical invariant tests, and `bun run bench`.

## 1.0.0 — 2027-01-01
- Initial release with Polymarket + Kalshi adapters, 7 MCP tools, `stdio` + Streamable HTTP transports, CI, and Dockerfile.
