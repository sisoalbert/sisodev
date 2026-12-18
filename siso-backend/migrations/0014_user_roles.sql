-- Account roles for the admin dashboard (siso-admin, docs/admin.md). Every account is a 'user';
-- 'admin' unlocks the /api/v1/admin routes. There is no API that grants the first admin: it is
-- set in D1 directly (docs/admin.md, Creating an admin).
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'));

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role) WHERE role <> 'user';
