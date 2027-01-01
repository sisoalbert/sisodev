-- Outside tools for one AI agent (docs/agents.md, "Connected tools (MCP)"): each row links one MCP
-- server to exactly one agent. `config_enc` is the server's URL and access token, encrypted with
-- MCP_ENCRYPTION_KEY because either can hold a secret; `host` is the only part kept readable.
-- `tools_json` is the tool list from the last connect or refresh, with which ones the owner allows.
CREATE TABLE IF NOT EXISTS agent_mcp_servers (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  agent_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  config_enc TEXT NOT NULL,
  protocol TEXT NOT NULL,
  tools_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_mcp_servers_agent ON agent_mcp_servers(agent_user_id, created_at);
