-- One row per request to the AI model made for an agent's reply, retries included, for the Costs
-- tab of the admin dashboard (docs/admin.md). Numbers and IDs only: never prompts, replies or tool
-- arguments. NULL means OpenRouter did not report the value, which is not the same as zero.
-- Pruned after 365 days by the hourly scheduled run.
--
-- No foreign keys on purpose: rows outlive the agent so past totals stay right. Deleting an agent
-- or its owner's account clears owner_id and conversation_id (lib/agent-costs.ts).
CREATE TABLE IF NOT EXISTS agent_model_calls (
  id TEXT PRIMARY KEY,
  -- When the request started (ISO, UTC).
  created_at TEXT NOT NULL,
  agent_user_id TEXT NOT NULL,
  owner_id TEXT,
  conversation_id TEXT,
  -- The run (one reply) in the chat's own `agent_runs` trace.
  run_id TEXT NOT NULL,
  -- Which model call of the run (1-3), and which try of that call (1-2).
  call_index INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  requested_model TEXT NOT NULL,
  -- The model OpenRouter routed to.
  model TEXT,
  generation_id TEXT,
  ok INTEGER NOT NULL,
  http_status INTEGER,
  -- A short code (lib/openrouter.ts ModelAttemptError), never the provider's message.
  error TEXT,
  finish_reason TEXT,
  duration_ms INTEGER NOT NULL,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  -- Prompt tokens read from, and written to, the provider's cache.
  cached_tokens INTEGER,
  cache_write_tokens INTEGER,
  reasoning_tokens INTEGER,
  -- USD, exactly as OpenRouter reports it in usage.cost (1 credit = $1).
  cost REAL
);

-- `id` breaks ties, so paging stays correct when two calls share a timestamp.
CREATE INDEX IF NOT EXISTS idx_agent_model_calls_created ON agent_model_calls(created_at, id);
CREATE INDEX IF NOT EXISTS idx_agent_model_calls_agent
  ON agent_model_calls(agent_user_id, created_at, id);
