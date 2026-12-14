-- Monotonic version of the conversation summary pushed from the ChatRoom Durable Object.
-- D1 writes are guarded with `sync_version < ?` so a slow, older write can never overwrite
-- a newer snapshot, and clients use the version to ignore out-of-order inbox events.
ALTER TABLE conversations ADD COLUMN sync_version INTEGER NOT NULL DEFAULT 0;
