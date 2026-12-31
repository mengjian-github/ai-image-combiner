-- AI Image Combiner: site tables for contact, usage, presets, orders, entitlements and analytics.
CREATE TABLE IF NOT EXISTS shipsite_contact_messages (
  id TEXT PRIMARY KEY,
  path TEXT,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ship_usage (
  owner TEXT NOT NULL,
  period TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner, period)
);

CREATE TABLE IF NOT EXISTS ship_presets (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  title TEXT NOT NULL,
  feather INTEGER NOT NULL DEFAULT 0,
  shadow_direction TEXT NOT NULL DEFAULT 'S',
  shadow_softness INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ship_presets_owner ON ship_presets(owner);

CREATE TABLE IF NOT EXISTS ship_rate (
  owner TEXT NOT NULL,
  hour TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, hour)
);

CREATE TABLE IF NOT EXISTS ship_orders (
  id TEXT PRIMARY KEY,
  owner TEXT,
  email TEXT,
  project TEXT NOT NULL,
  tier TEXT NOT NULL,
  period TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'usd',
  status TEXT NOT NULL DEFAULT 'pending',
  provider TEXT NOT NULL DEFAULT 'stripe',
  provider_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ship_orders_ref ON ship_orders(provider_ref);

CREATE TABLE IF NOT EXISTS ship_entitlements (
  owner TEXT PRIMARY KEY,
  tier TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  provider TEXT NOT NULL DEFAULT 'stripe',
  provider_ref TEXT,
  order_id TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ship_events_dedupe (
  event_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipsite_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  path TEXT,
  props TEXT,
  sid TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipsite_relay_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT,
  processed_at_ms INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_sub TEXT,
  user_email TEXT,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS shipsite_auth_identities (
  provider TEXT NOT NULL,
  provider_sub TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  created_at TEXT,
  PRIMARY KEY (provider, provider_sub)
);
