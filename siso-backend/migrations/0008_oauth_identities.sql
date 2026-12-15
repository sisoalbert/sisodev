-- External OAuth identities (e.g. Google) linked to local user accounts.
-- Keyed by immutable provider subject (`sub`), never solely by mutable email.
-- Passwordless OAuth-only accounts store the sentinel `oauth_only` in `users.password_hash`
-- rather than rebuilding `users` (avoids foreign-key cascade risk in D1).
CREATE TABLE IF NOT EXISTS oauth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  email TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(provider, provider_user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_oauth_identities_user_id ON oauth_identities(user_id);
