-- The AI model each agent replies with (docs/agents.md): an OpenRouter model id from the list in
-- src/lib/agent-models.ts, picked by the owner. The default also moves every existing agent off the
-- free router. An id that later leaves the list falls back to the default model in the Worker.
ALTER TABLE agents ADD COLUMN model TEXT NOT NULL DEFAULT 'mistralai/mistral-5-flash';
