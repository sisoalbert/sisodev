# Admin dashboard (`siso-admin`)

`siso-admin/` is a small Vite + React single-page app for operators. It signs in with a normal
Siso account and only works for accounts whose `users.role` is `admin`.

## Tabs

| Tab | Shows |
| --- | --- |
| Overview | user totals, new sign-ups (24h / 7d / 30d), active users (DAU/WAU/MAU from session `last_seen_at`), verified share, active sessions, a 30-day sign-up chart, sign-ups by platform and country, content totals, security events of the last 7 days |
| Users | searchable (email or username), filterable (role) and sortable list, 25 per page; a row opens the user page |
| User page (`#/users/<id>`) | profile and sign-up origin, per-user counts, active sessions, push devices, the last 50 security events; actions **Make admin / Remove admin** and **Sign out everywhere** |
| Activity | the `audit_events` log across all accounts, filterable by event, paged with "Load older" |
| Messaging | push devices by platform, notifications by type, reminders by status |
| System | `/health` status and round trip for the API the dashboard uses, and the signed-in admin |

**Privacy:** admins see account metadata only. The API never returns note titles or bodies,
chat messages, reminder text, password hashes or raw IP addresses (session IPs stay in D1).
Active-user numbers are approximate because `last_seen_at` is touched at most hourly
(`lib/sessions.ts`).

## Backend

- Migration `0014_user_roles.sql` adds `users.role` (`'user'` default, or `'admin'`).
- `middleware/auth.ts` `requireAdmin` runs after `requireAuth` and reads the role from D1 on
  every request, so a demotion takes effect at once. Non-admins get `403`.
- `routes/admin.ts`, mounted at `/api/v1/admin`:

| Route | Purpose |
| --- | --- |
| `GET /me` | the admin; the dashboard calls it after sign-in |
| `GET /stats` | everything on Overview and Messaging, in one D1 batch |
| `GET /users?q=&role=&sort=&limit=&offset=` | user list (`sort`: `newest`, `oldest`, `email`, `last_seen`) |
| `GET /users/:id` | user page data |
| `PATCH /users/:id` `{ "role": "user" \| "admin" }` | change a role; an admin cannot change their own, so at least one admin always remains |
| `POST /users/:id/revoke-sessions` | delete all of a user's sessions (their push devices cascade); not for yourself |
| `GET /audit-events?event=&before=&limit=` | audit log, newest first; `nextBefore` is the cursor for the next page |

Role changes and revocations are written to `audit_events` as `admin_role_changed` /
`admin_sessions_revoked` on the affected account. Tests: `siso-backend/test/admin.test.ts`.

## Running it

```bash
bun backend                   # http://localhost:5173
bun admin                     # http://localhost:5174
```

Point the local dashboard at the local backend with `siso-admin/.env.local`:

```
VITE_API_URL=http://localhost:5173
```

Port 5174 is in `ALLOWED_ORIGINS` for local development only (production only allows
`https://admin.sisodev.com`). The dashboard always uses bearer tokens (`X-Auth-Mode: bearer`)
kept in `sessionStorage`, so a session ends when the tab closes. If the signed-in account is
not an admin, the dashboard signs that session out at once.

## Creating an admin

There is deliberately no API that grants the first admin. Create the account normally (app sign
up, or `POST /api/v1/auth/register`), then set the role in D1:

```bash
cd siso-backend
# production
npx cf d1 query 3d3e853e-4aac-4296-9b4a-061e421248f4 \
  --sql "UPDATE users SET role = 'admin' WHERE email = 'you@example.com'"
```

`cf d1 query` has no local mode; for the local database run the same `UPDATE` with `sqlite3`
against the file under `siso-backend/.cloudflare/state/v3/d1/`. After that, admins promote
others from the user page.

## Deploying

1. `bun --cwd siso-backend db:migrate:remote` (adds `users.role`), then `bun backend:deploy`
   (admin routes and the `https://admin.sisodev.com` CORS origin).
2. The dashboard is the Vercel project `siso-admin`, linked from `siso-admin/` (its own
   `.vercel/`, separate from the client's root link) and served on `https://admin.sisodev.com`
   (Cloudflare DNS: `admin` CNAME `cname.vercel-dns.com`, DNS only). Deploy with
   `cd siso-admin && vercel deploy --prod`. `siso-admin/.vercelignore` keeps `.env*.local` out of
   the upload so a local `VITE_API_URL` is never built in; production uses the default Worker URL.
   The page sends `noindex` and `X-Frame-Options: DENY` (`siso-admin/vercel.json`).
