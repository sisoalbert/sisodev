-- Daily usage counters per AI agent, for the admin dashboard (docs/admin.md, docs/agents.md).
-- One row per (UTC day, agent, metric), bumped once per agent run with an upsert, so it costs a
-- few row writes per reply. Metrics: 'run', 'model_call', 'tool_call', 'tool:<name>',
-- 'tool_error', 'fallback', 'reminder_posted'. Full per-run traces (prompts' outcomes, tool
-- arguments and results) live in each chat's ChatRoom Durable Object, not here. Pruned after
-- 90 days by the hourly scheduled run.
CREATE TABLE IF NOT EXISTS agent_activity_daily (
  day TEXT NOT NULL,
  agent_user_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, agent_user_id, metric),
  FOREIGN KEY (agent_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_agent_activity_day ON agent_activity_daily(day, metric);
