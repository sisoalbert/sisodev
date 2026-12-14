-- 1:1 direct chat conversation index.
-- Messages and authoritative read watermarks live in each conversation's ChatRoom Durable Object
-- (SQLite); this table powers inbox listing, membership checks, unread badges, and last-message previews.
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_a_id TEXT NOT NULL,
  user_b_id TEXT NOT NULL,
  last_message_id TEXT,
  last_message_seq INTEGER NOT NULL DEFAULT 0,
  last_message_text TEXT,
  last_message_sender_id TEXT,
  last_message_at TEXT,
  user_a_read_seq INTEGER NOT NULL DEFAULT 0,
  user_b_read_seq INTEGER NOT NULL DEFAULT 0,
  user_a_unread_count INTEGER NOT NULL DEFAULT 0,
  user_b_unread_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (user_a_id < user_b_id),
  UNIQUE (user_a_id, user_b_id),
  FOREIGN KEY (user_a_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (user_b_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_conversations_user_a
  ON conversations(user_a_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_user_b
  ON conversations(user_b_id, updated_at DESC);
