-- AI agents (docs/agents.md). An agent is a bot account: a row in `users` (is_agent = 1, so it has
-- a username and joins `conversations` exactly like a person) plus a row here with its persona.
-- Only the owner can chat with it; agents never appear in user search and cannot sign in (their
-- password_hash is the 'agent_only' sentinel and no session is ever created for them).
ALTER TABLE users ADD COLUMN is_agent INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS agents (
  user_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  -- Accent color key ('blue', 'purple', ...) and the frog eye set (0-12, assets/frog-svg/eyes).
  color TEXT NOT NULL,
  eyes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agents_owner ON agents(owner_id, created_at DESC);
