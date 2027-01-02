-- Session table shared with the platform auth module, plus subscription id on orders.
CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_sub TEXT,
  user_email TEXT,
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_shipsite_sessions_hash ON shipsite_sessions(token_hash);

-- Keep earlier direct sign-in sessions valid after the switch.
INSERT OR IGNORE INTO shipsite_sessions (id, token_hash, user_sub, user_email, expires_at)
  SELECT id, token_hash, user_sub, user_email, expires_at FROM sessions;

ALTER TABLE ship_orders ADD COLUMN subscription_id TEXT;

-- Account tables shared with lib/shipsite-auth.mjs (sessions, identities) and
-- the merchant account view of paid entitlements (pay orders, entitlements).
CREATE TABLE IF NOT EXISTS shipsite_identities (
  user_sub TEXT PRIMARY KEY,
  email TEXT,
  name TEXT,
  picture TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS shipsite_pay_orders (
  id TEXT PRIMARY KEY,
  user_sub TEXT,
  mode TEXT,
  provider TEXT,
  status TEXT,
  plan TEXT,
  subscription_id TEXT,
  amount_minor INTEGER,
  currency TEXT,
  email TEXT,
  project TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS shipsite_entitlements (
  id TEXT PRIMARY KEY,
  subject TEXT UNIQUE,
  user_sub TEXT,
  order_id TEXT,
  plan_key TEXT,
  subscription_id TEXT,
  current_period_end TEXT,
  status TEXT,
  mode TEXT,
  provider TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS ship_events_dedupe (
  event_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);
