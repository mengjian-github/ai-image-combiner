-- One-time Google OAuth states bound to a per-browser proof cookie, expiring in
-- 600s and consumed atomically before code exchange. Each start inserts its own
-- row so concurrent attempts do not overwrite each other.
CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  return_to TEXT NOT NULL DEFAULT '/',
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states(expires_at);
