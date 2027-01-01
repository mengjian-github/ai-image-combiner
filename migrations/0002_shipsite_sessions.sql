-- Platform auth sessions table and copy of existing legacy sessions.
CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_sub TEXT NOT NULL,
  user_email TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT
);

INSERT OR IGNORE INTO shipsite_sessions (id, token_hash, user_sub, user_email, expires_at, created_at)
  SELECT 'legacy_' || id, token_hash, user_sub, user_email, COALESCE(expires_at, '2099-01-01T00:00:00Z'), NULL
  FROM sessions
  WHERE token_hash IS NOT NULL AND user_sub IS NOT NULL;
