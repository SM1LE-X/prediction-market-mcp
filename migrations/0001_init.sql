-- v3.1.0 Point-in-Time L2 & Resolution Snapshotter Schema (Cloudflare D1 / SQLite)
-- Un-backfillable historical orderbook microstructure, canonical event ontology, and settlement outcomes.

CREATE TABLE IF NOT EXISTS canonical_events (
  canonical_event_id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS venue_mappings (
  canonical_event_id TEXT NOT NULL,
  venue TEXT NOT NULL,
  market_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  cutoff_iso TEXT,
  resolution_verdict TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (canonical_event_id, venue, market_id),
  FOREIGN KEY (canonical_event_id) REFERENCES canonical_events(canonical_event_id)
);

CREATE TABLE IF NOT EXISTS l2_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_at TEXT NOT NULL,
  canonical_event_id TEXT NOT NULL,
  venue TEXT NOT NULL,
  market_id TEXT NOT NULL,
  mid REAL,
  best_bid REAL,
  best_ask REAL,
  spread_bps REAL,
  microprice REAL,
  imbalance_ratio REAL,
  effective_spread_1k_bps REAL,
  bid_depth_usd REAL NOT NULL,
  ask_depth_usd REAL NOT NULL,
  fee_bps REAL,
  volume_24h_usd REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS resolution_outcomes (
  canonical_event_id TEXT NOT NULL,
  venue TEXT NOT NULL,
  market_id TEXT NOT NULL,
  resolved_outcome TEXT NOT NULL,
  resolved_at TEXT NOT NULL,
  disputed INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  PRIMARY KEY (canonical_event_id, venue, market_id)
);

CREATE INDEX IF NOT EXISTS idx_l2_snapshots_captured_at ON l2_snapshots (captured_at);
CREATE INDEX IF NOT EXISTS idx_l2_snapshots_event_time ON l2_snapshots (canonical_event_id, captured_at);
CREATE INDEX IF NOT EXISTS idx_l2_snapshots_venue_market ON l2_snapshots (venue, market_id, captured_at);
CREATE INDEX IF NOT EXISTS idx_venue_mappings_venue_market ON venue_mappings (venue, market_id);
