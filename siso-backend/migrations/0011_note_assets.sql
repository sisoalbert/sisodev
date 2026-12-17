-- Images inside notes. The bytes live in the private R2 bucket `siso-note-files` (binding
-- NOTE_FILES, never public); this table is the index used for ownership checks, quotas and
-- clean-up. The client generates `id`, so an upload that is retried after a dropped connection
-- is idempotent (docs/note-images.md).
CREATE TABLE IF NOT EXISTS note_assets (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_note_assets_note ON note_assets(note_id);
CREATE INDEX IF NOT EXISTS idx_note_assets_user ON note_assets(user_id);
