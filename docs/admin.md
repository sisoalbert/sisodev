# Admin dashboard (`siso-admin`)

`siso-admin/` is a small Vite + React single-page app for operators. It signs in with a normal
Siso account and only works for accounts whose `users.role` is `admin`.

## Tabs

| Tab | Shows |
| --- | --- |
| Overview | user totals, new sign-ups (24h / 7d / 30d), active users (DAU/WAU/MAU from session `last_seen_at`), verified share, active sessions, a 30-day sign-up chart, sign-ups by platform and country, content totals, security events of the last 7 days |
| Users | searchable (email or username), filterable (role) and sortable list with what each user's agents cost this month and their limit, 25 per page; a row opens the user page |
| Agents | AI agent totals, replies per day and tools called (30 days), then every agent with its owner, last message, message count, runs and tool calls (30 days), scheduled chat reminders and memory size; a row opens the agent page |
| Costs | what the agents' model calls use, for the last 7, 30 or 90 days: total cost, calls, tokens in and out, averages per reply, failed calls, response time, charts per day, the agents and models that use the most tokens; then every call on record with filters (agent, model, result), 50 at a time with "Load older" |
| Accounting | the balance left in large type: money added by hand, less what the recorded model calls cost; a form to add money (with a note), and the newest 100 entries |
| Agent page (`#/agents/<id>`) | persona (description, instructions), memory, 30-day usage and tool counts, the agent's chat reminders, and its chat with the owner: messages oldest to newest with "Load older", and under each agent message the trace of the run that wrote it (trigger, outcome, duration, every model call with the model and its text, every tool call with arguments and result) |
| User page (`#/users/<id>`) | profile and sign-up origin, per-user counts, the **monthly AI limit** (spent this month, change it or go back to the default), active sessions, push devices, the last 50 security events; actions **Make admin / Remove admin** and **Sign out everywhere** |
| Activity | the `audit_events` log across all accounts, filterable by event, paged with "Load older" |
| Messaging | push devices by platform, notifications by type, reminders by status |
| System | `/health` status and round trip for the API the dashboard uses, and the signed-in admin |

**Privacy:** admins see account metadata, never note titles or bodies, chats between people,
email reminder text, password hashes or raw IP addresses (session IPs stay in D1). The one
exception is **AI agents**: the Agents tab shows an agent's persona, memory, chat reminders and
its chat with its owner, including every tool call. Only agent chats are reachable (a chat
between two people returns `404`), and every view is written to the owner's security log:
`admin_viewed_agent` when an agent page opens, `admin_viewed_agent_chat` when its chat's first
page loads. The privacy policy (`siso-client/src/content/legal.ts`, sections 5 "AI features"
and 6 "Who can see your data") describes this access and the AI providers; keep it in step when
the admin view or the AI data flow changes.
The Costs tab holds IDs and numbers only (no prompts, replies or tool arguments), so opening it
is not audited.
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
| `PUT /users/:id/ai-limit` `{ "limitCents": 500 }` | set the user's monthly AI limit in whole US cents, $0 to $1,000; `null` goes back to the default (`docs/agents.md`, Monthly limit). Allowed for yourself |
| `POST /users/:id/revoke-sessions` | delete all of a user's sessions (their push devices cascade); not for yourself |
| `GET /audit-events?event=&before=&limit=` | audit log, newest first; `nextBefore` is the cursor for the next page |
| `GET /agents/stats` | agent totals, 30-day usage (`runs`, `modelCalls`, `toolCalls`, `toolErrors`, `fallbacks`, `remindersPosted`), tools called, replies per day |
| `GET /agents?q=&limit=&offset=` | agent list; `q` matches the agent's name or @handle or the owner's email |
| `GET /agents/:id` | agent page data (audited as `admin_viewed_agent`) |
| `GET /agents/:id/conversations/:conversationId?before=&limit=` | a page of the agent's chat, newest first, with `runs` (the traces behind its messages); `before` is the oldest seq shown; the first page is audited as `admin_viewed_agent_chat` |
| `GET /costs/stats?days=` | model call totals, per day, per agent and per model (`days` 1-365, default 30, UTC days including today) |
| `GET /costs/calls?agent=&model=&status=&before=&limit=` | every recorded call, newest first; `status` is `ok` or `failed`, `model=unknown` finds calls that never reached a model, `nextBefore` is the cursor for the next page |
| `GET /accounting` | `balance`, `added`, `spent` (USD, all time), `callsWithoutCost` and the newest 100 entries |
| `POST /accounting/entries` `{ "amountCents": 500, "note": "" }` | add money; whole cents, negative for a correction, at most $1,000,000 |

Agent routes live in `routes/admin-agents.ts`, mounted under the same `requireAdmin`. Usage
numbers come from `agent_activity_daily` (D1, `0018_agent_activity.sql`: per agent, per UTC day,
per metric, bumped once per run, pruned after 90 days). Run traces come from the chat's own
`ChatRoom` Durable Object (`agent_runs`, newest 300 per chat, read with `getAgentThread`), so
recording them costs no D1 writes (`docs/agents.md`, Run traces).

### Model call costs

Cost routes live in `routes/admin-costs.ts` and read the D1 table `agent_model_calls`
(`0019_agent_model_calls.sql`, `lib/agent-costs.ts`): one row per request to OpenRouter made for an
agent's reply, **failures and retries included**, with the agent, chat, run, model, OpenRouter's
`gen-…` ID, result, duration, tokens and cost.

- **Unknown is not zero.** A token count or cost OpenRouter did not report is `NULL`, shown as
  "Unknown". Sums cover only the calls that reported a value, and the cards say how many did.
- **Rand amounts are estimates.** Next to dollars the dashboard shows rand, worked out in the
  browser with the fixed rate `ZAR_PER_USD` in `siso-admin/src/format.ts`. Nothing is fetched, so
  update it (and `ZAR_RATE_DATE`) by hand when the rate moves. Limits and balances stay in USD.
- **Costs are in USD.** `cost` is stored exactly as `usage.cost` reports it. OpenRouter calls the
  unit credits, and its docs define 1 credit as $1
  (https://openrouter.ai/docs/api_reference/limits). It is what OpenRouter charged, so nothing is
  worked out from model prices. Each agent uses the paid model its owner picked (`docs/agents.md`, Models);
  calls from before that used `openrouter/free` and cost zero.
- **Cache tokens** are part of the input tokens: `cached_tokens` were read from the provider's
  cache, `cache_write_tokens` were written to it (only some models report and charge for writes).
- **Agents only.** Note summaries and handwriting use the same OpenRouter key but are not recorded,
  so the totals can be lower than the OpenRouter bill. Calls from before this table existed were
  never saved.
- **Requests, not calls of the loop.** The Agents tab counts a retried model call once; the Costs
  tab counts both requests, so its number can be higher.
- **Failures are codes** (`timeout`, `network_error`, `http_error`, `invalid_json`,
  `upstream_error`, `empty_response`), never the provider's message, which can quote the prompt.
- **Deletion.** Rows stay when an agent or its owner's account is deleted, so past totals don't
  change, but `owner_id` and `conversation_id` are cleared and the page shows "Deleted agent".
  Rows are pruned after 365 days by the hourly run.

### Balance (Accounting tab)

`routes/admin-accounting.ts` and `0020_accounting.sql`. Balance = `accounting_entries` (money added by
hand, in cents) less the cost of every row in `agent_model_calls`.

- **Worked out on read.** Spending is summed from the recorded calls, so there is no second copy to
  drift, and a call is deducted as soon as its row is written.
- **Pruning keeps the balance.** When the hourly run deletes calls older than 365 days,
  `pruneAgentModelCalls` adds their cost to `accounting_pruned_costs` (one row) in the same
  transaction. Delete old calls only that way.
- **Append-only.** There is no edit or delete; a mistake is corrected with a minus amount.
- **What is deducted.** Exactly what OpenRouter reported: older `openrouter/free` calls take off $0, and calls
  without a reported cost take off nothing (the page counts them). Note summaries and handwriting are
  not recorded, so not deducted. If a paid model is ever used for them, record those calls too.
- **A record only.** It does not top up or read the OpenRouter account, and agents keep replying when
  it reaches zero (each user's monthly limit is what stops them).

Role changes and revocations are written to `audit_events` as `admin_role_changed` /
`admin_sessions_revoked` / `admin_ai_limit_changed` on the affected account. Tests: `siso-backend/test/admin.test.ts`,
`siso-backend/test/admin-agents.test.ts`, `siso-backend/test/admin-costs.test.ts` and
`siso-backend/test/admin-accounting.test.ts`.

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

1. `bun --cwd siso-backend db:migrate:remote` (`0014` adds `users.role`, `0018` adds
   `agent_activity_daily`, `0019` adds `agent_model_calls`, `0022` adds the AI limits), then `bun backend:deploy` (admin routes, run tracing and the
   `https://admin.sisodev.com` CORS origin).
2. The dashboard is the Vercel project `siso-admin`, linked from `siso-admin/` (its own
   `.vercel/`, separate from the client's root link) and served on `https://admin.sisodev.com`
   (Cloudflare DNS: `admin` CNAME `cname.vercel-dns.com`, DNS only). Deploy with
   `cd siso-admin && vercel deploy --prod`. `siso-admin/.vercelignore` keeps `.env*.local` out of
   the upload so a local `VITE_API_URL` is never built in; production uses the default Worker URL.
   The page sends `noindex` and `X-Frame-Options: DENY` (`siso-admin/vercel.json`).
