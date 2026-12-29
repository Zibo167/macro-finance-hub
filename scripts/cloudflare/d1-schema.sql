-- Macro-Finance Hub private research D1 schema (private-only, never exposed publicly).

CREATE TABLE IF NOT EXISTS private_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS private_catalog (
  code TEXT PRIMARY KEY,
  record_type TEXT NOT NULL,
  meta_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS private_overview_month (
  month TEXT PRIMARY KEY,
  items_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS private_series_chunks (
  code TEXT NOT NULL,
  chunk_idx INTEGER NOT NULL,
  points_json TEXT NOT NULL,
  PRIMARY KEY (code, chunk_idx)
);

CREATE TABLE IF NOT EXISTS private_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  role TEXT NOT NULL,
  kdf TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  salt_hex TEXT NOT NULL,
  hash_hex TEXT NOT NULL,
  totp_secret TEXT,
  totp_last_step INTEGER,
  profile_version TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS private_activation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  host TEXT NOT NULL,
  started INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  consumed INTEGER,
  kdf TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  salt_hex TEXT NOT NULL,
  hash_hex TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS private_sessions (
  sid_hash TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  profile_version TEXT NOT NULL,
  issued_ms INTEGER NOT NULL,
  touched_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS private_challenges (
  pre_hash TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  expires_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS private_failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_ms INTEGER NOT NULL
);
