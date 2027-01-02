-- Session table read by /api/auth/me and /api/auth/logout and written by the
-- platform auth module (lib/shipsite-auth.mjs). Token hash is SHA-256 hex of
-- the shipsite_session cookie token.
CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_sub TEXT,
  user_email TEXT,
  user_name TEXT,
  user_picture TEXT,
  expires_at TEXT,
  created_at TEXT
);

-- Keep sessions created before this table existed valid.
INSERT OR IGNORE INTO shipsite_sessions (id, token_hash, user_sub, user_email, expires_at)
  SELECT id, token_hash, user_sub, user_email, expires_at FROM sessions;
