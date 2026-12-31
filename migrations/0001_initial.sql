-- One row per discussion created through the form. The body is not stored: GitHub holds
-- it publicly. email is the only copy of the poster's address and never goes to GitHub.
CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  discussion_node_id TEXT NOT NULL UNIQUE,
  discussion_url TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  name TEXT,
  email TEXT,
  locale TEXT NOT NULL,
  app_version TEXT,
  platform TEXT,
  created_at TEXT NOT NULL
);

-- Submission attempts per client. ip_hash is SHA-256 of the IP with a secret salt; the
-- raw address is never stored. attempted_at is epoch milliseconds.
CREATE TABLE rate_limit_attempts (
  ip_hash TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);

CREATE INDEX rate_limit_attempts_by_ip ON rate_limit_attempts (ip_hash, attempted_at);
CREATE INDEX rate_limit_attempts_by_time ON rate_limit_attempts (attempted_at);
