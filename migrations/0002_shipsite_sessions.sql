-- Sessions written by the platform auth module (lib/shipsite-auth.mjs).
-- token_hash is the SHA-256 hex of the shipsite_session cookie token.
CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_sub TEXT,
  user_email TEXT,
  expires_at TEXT
);
