# Changelog

## 2.0.0 — 2027-01-01

### Added
- **Manifold Markets** live venue adapter (`src/venues/manifold.ts`) with search, detail, bet-tape price history, and synthetic CPMM orderbook depth.
- **`get_price_history`** tool wired to Polymarket Data API v2 (`/v2/prices-history`), Kalshi Trade API v2 candlesticks, and Manifold bets, returning 1h/24h deltas (bps), high/low, realized volatility (bps), and steam flags.
- **`scan_opportunities`** live multi-venue scanner: tightest spreads, Polymarket negRisk Dutch-book overround/underround anomalies, cross-venue Polymarket ↔ Kalshi ↔ Manifold price divergences, and market-making candidates.
- **Correlated Portfolio Kelly** in `size_kelly` (`bets[]`, `correlation`, `max_total_exposure_pct`) via covariance-matrix Gaussian elimination.
- **Orderbook microstructure** on `get_orderbook` and `simulate_sweep`: `imbalanceRatio`, size-weighted `microprice`, and `effectiveSpread1kBps`.
- **2027 MCP Protocol upgrades**: `GET /.well-known/mcp/server-card.json`, dynamic resource template `prediction-market://markets/{venue}/{id}`, tool `annotations`, and `structuredContent`.
- **Software-factory verification**: mathematical invariant/property tests (`test/unit/invariants.test.ts`), `bun run bench` (`scripts/bench.ts`), `ARCHITECTURE.md`, and `docker-compose.yml`.

### Improved
- Cut `search_markets` payload size ~70% by omitting verbose `resolutionRules` from list rows (still returned in `get_market` and dynamic market resources).
- Improved search recall via Polymarket `/public-search` and Kalshi `/markets?mve_filter=exclude` merged with `/events`.

## 1.0.0 — 2027-01-01
- Initial release with Polymarket + Kalshi adapters, 7 MCP tools, `stdio` + Streamable HTTP transports, CI, and Dockerfile.
