-- Agent notes (docs/agents.md, "Agent notes"): Markdown notes an AI agent writes with its tools and
-- keeps up to date itself. Separate from `notes`, which are the owner's own: agents never read those,
-- and app versions without agent notes must not open one in the canvas editor and save over it.
-- `revision` goes up on every change, so an agent can only rewrite text it has just read.
CREATE TABLE IF NOT EXISTS agent_notes (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  agent_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_notes_agent ON agent_notes(agent_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_notes_owner ON agent_notes(owner_id, updated_at DESC);
