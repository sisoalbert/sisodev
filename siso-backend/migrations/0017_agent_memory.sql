-- Agent memory (docs/agents.md): a short Markdown note of durable facts about the owner that the
-- agent keeps with its add_memory / remove_memory tools and the owner can edit in the app. One
-- bullet per line, "- [id] YYYY-MM-DD: fact". Capped at 4000 characters by the Worker. It is
-- injected into the agent's prompt as notes, never as instructions.
ALTER TABLE agents ADD COLUMN memory_md TEXT NOT NULL DEFAULT '';
