-- Optional, unique username per user. Stored lowercase (3-20 chars: a-z, 0-9, underscore).
-- NULL means the user has not picked one; uniqueness only applies to non-null values.
ALTER TABLE users ADD COLUMN username TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username) WHERE username IS NOT NULL;
