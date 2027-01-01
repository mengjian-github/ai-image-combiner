-- Platform session table read by the site's /api/auth/me and /api/auth/logout
-- fallbacks and written by lib/shipsite-auth.mjs (read-only kit module).
-- Columns match what lib/shipsite-auth.mjs expects: id, token_hash,
-- user_sub, user_email, expires_at (ISO string).
CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_sub TEXT,
  user_email TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_shipsite_sessions_token ON shipsite_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_shipsite_sessions_sub ON shipsite_sessions(user_sub);
