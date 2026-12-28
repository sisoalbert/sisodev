# Handover: Costs tab in the admin dashboard

Written 2026-12-22 for the agent taking over this task. **Built and released on
2026-12-22** (backend, admin, web app and phone update): how it works is in `docs/admin.md` (Model call
costs) and `docs/agents.md`. The unit of `usage.cost` is settled: OpenRouter's docs define 1 credit as
$1 USD. Still open: confirm that a real agent reply shows up in the tab. The rest is the original brief.
Read `CLAUDE.md`, `docs/admin.md` and `docs/agents.md` first; this file only adds what they don't say.

## The task

The owner wants to track what the AI agents cost:

1. **Write down every agent call**: its cost, the agent ID and the tokens, in detail.
2. **Add a new tab to the admin dashboard** (`siso-admin`) that shows those calls.
3. **Put summary numbers at the top** of the tab: the number of calls and other useful facts.

"Call" here means one request to the AI model. One agent reply makes 1 to 3 of them, and each can be
retried once, so a reply can produce up to 6 requests.

## What you can do from this computer

Checked on 2026-12-22. The command-line tools are signed in on the owner's Mac; a cloud session or
another computer would need its own sign-in.

| Ability | How | Status |
| --- | --- | --- |
| Change the backend, app, web and admin code | Edit the repo | Ready |
| Run everything locally | `bun backend` (:5173), `bun admin` (:5174), `bun client:web` (:8081) | Ready; run `bun --cwd siso-backend db:migrate:local` first |
| Change the production database (D1) | `bun --cwd siso-backend db:migrate:remote` | Signed in to Cloudflare |
| Deploy the Cloudflare backend | `bun backend:deploy` | Signed in to Cloudflare |
| Deploy the admin dashboard | `cd siso-admin && vercel deploy --prod` | Signed in to Vercel |
| Deploy the web app | `vercel --prod --yes` from the repo root | Signed in to Vercel |
| Update the phone apps over the air | `bunx eas-cli update` in `siso-client` (`docs/ota-updates.md`) | Signed in to Expo; reaches 1.3.0 builds only |
| Commit and push to `main` | git, with the owner's own identity | Ready |

This task needs the database, the backend and the admin dashboard. It needs no web app deploy or
phone update unless you change the privacy policy text (see "Privacy").

### Having access is not permission

- **Commit, push or open a PR only when the owner says so in that message.** Never put Claude in a
  commit, as author or co-author, or in a PR description.
- **Ask before production changes**: the remote migration, the backend deploy and the admin deploy.
  This document is not that approval.
- Never print or commit secrets (`.dev.vars`, `.env.local`). `OPENROUTER_API_KEY` is already set in
  production.

## What exists today

| Piece | Where | What it records |
| --- | --- | --- |
| Model request | `siso-backend/src/lib/openrouter.ts` (`attemptChat`, `chat`, `agentCompletionWithOpenRouter`) | Reads the text, model and tool calls. **Ignores `usage` and `id`, so tokens and cost are lost here** |
| Reply loop | `lib/agent-tools.ts` `runAgentTurn` | One `model` step per call, at most 3 calls |
| Run trace | `durable-objects/chat-room.ts` `alarm()` and `saveAgentRun()` | `agent_runs` in each chat's own storage, newest 300 per chat |
| Daily counters | `lib/agent-trace.ts` `recordAgentActivity`, table `agent_activity_daily` in D1 | Counts per agent per day, kept 90 days |
| Admin API | `routes/admin-agents.ts`, mounted in `routes/admin.ts` after `requireAdmin` | Agents tab |
| Admin UI | `siso-admin/src/app.tsx` (`TABS` and the `page` switch), `src/tabs/`, `src/components/` | Overview, Users, Agents, Activity, Messaging, System |

Things that will affect your design:

- **Every call uses `openrouter/free` today, so expect costs of zero or close to it.** Tokens and
  call counts are the useful numbers for now, and cost starts to matter if a paid model is used.
- **Past calls can't be filled in.** Their tokens were never saved. Show the date tracking began, as
  `TracingNote` in `tabs/agents.tsx` does, so zeros aren't read as "no activity".
- **Retries are hidden inside `chat()`.** Recording only its final result would miss first attempts.
- **A crash loses the steps.** `run.steps` is set only after `runAgentTurn` returns, so if it throws,
  calls already made are not recorded. Collect calls in something the caller owns.
- **Reminder posts don't call the model**, so they have no cost.
- **Note summaries and handwriting** (`routes/ai.ts`) use the same OpenRouter key but are not agents.

## What OpenRouter returns

From [usage accounting](https://openrouter.ai/docs/use-cases/usage-accounting) and the
[API overview](https://openrouter.ai/docs/api-reference/overview), read 2026-12-22:

- `usage` is always in a normal response. No extra parameter is needed, and
  `usage: { include: true }` is deprecated.
- Fields: `prompt_tokens`, `completion_tokens`, `total_tokens`,
  `prompt_tokens_details.cached_tokens`, `completion_tokens_details.reasoning_tokens`, `cost`
  (optional) and `cost_details`.
- `id` (`gen-…`) identifies the request. `GET /api/v1/generation?id=…` can look it up later.

**Not settled by the docs; check with a real call:**

- The unit of `usage.cost`. These pages say "credits", while the generation endpoint says USD.
  Compare the two for one request before putting a `$` on the page. If every call is free, both
  may be zero and prove nothing: a paid test call spends the owner's money, so ask first.
- Whether free models return `cost: 0` or leave it out.

## Suggested design

A recommendation, not a decision by the owner. Change it if you find something better.

### 1. Store one row per request

New migration `siso-backend/migrations/0019_agent_model_calls.sql` (check that 0019 is still the next
number), with a D1 table `agent_model_calls`:

| Column | Notes |
| --- | --- |
| `id` | Primary key, our own UUID |
| `created_at` | ISO time in UTC, when the request started |
| `agent_user_id` | The agent ID |
| `owner_id` | Who owns the agent; nullable |
| `conversation_id`, `run_id` | Link to the chat and its trace |
| `call_index`, `attempt` | Which of the 3 calls, and which try |
| `requested_model`, `model` | What we asked for, and what OpenRouter picked |
| `generation_id` | OpenRouter's `gen-…` ID; nullable |
| `ok`, `http_status`, `error`, `finish_reason` | How it ended |
| `duration_ms` | Time taken |
| `prompt_tokens`, `completion_tokens`, `total_tokens`, `cached_tokens`, `reasoning_tokens` | Nullable |
| `cost` | Nullable, exactly as OpenRouter reports it |

- **Missing is not zero.** Store `NULL` when a value isn't returned, and show "Unknown". Check that
  numbers are finite and not negative before saving.
- **Numbers and IDs only.** Never store prompts, replies or tool arguments in this table.
- **Why D1:** the page needs totals across all agents, and per-chat storage can't be queried
  together. Indexes also count towards the D1 write budget, so add only the ones the page uses
  (likely `created_at`, and `agent_user_id, created_at`).
- **Write once per run**, as one batch in the background (`ctx.waitUntil`) next to
  `recordAgentActivity`. A failed write must log an error and never break the reply.
- **Keep rows for a limited time**, for example 365 days, pruned in the hourly job in
  `src/index.ts` like `pruneAgentActivity`.

### 2. Capture it

1. In `openrouter.ts`, read `usage`, `id` and `finish_reason` in `attemptChat`, including when a 200
   response is empty or holds an error, because it may still have used tokens.
2. Report every attempt to the caller. Keep summaries and handwriting working as they do now.
3. Pass the attempts through `runAgentTurn` to `ChatRoom`, which knows the agent, owner, chat and run.
4. Optionally add tokens and cost to the `model` trace step, so the agent page shows them too. Old
   traces won't have them.

### 3. Admin API

New `routes/admin-costs.ts`, mounted at `/costs` in `routes/admin.ts` below the `requireAdmin` line:

- `GET /admin/costs/stats?days=30`: totals, per day, per agent and per model.
- `GET /admin/costs/calls?agent=&model=&status=&before=&limit=`: the call list, newest first, paged.
  Use a cursor that stays correct when two calls share a timestamp.

### 4. The Costs tab

Add `{ path: "/costs", label: "Costs" }` to `TABS`, its case in the `page` switch, and
`src/tabs/costs.tsx`. Reuse `Stat`, `Card`, `ColumnChart`, `BarList`, `useAsync` and the table styles.

- **Top:** total cost, number of calls, total tokens (input and output), average cost and tokens per
  reply, failed calls, average response time.
- **Middle:** cost, tokens and calls per day, then the agents and models that use the most.
- **Bottom:** every call with time, agent (name and ID, linking to `#/agents/<id>`), model, tokens in
  and out, cost, duration and result, with filters.
- **Label:** say that totals cover agent calls only, so they may be lower than the OpenRouter bill.
- `num()` rounds to 3 decimals, so tiny costs would show as 0. Add a cost formatter, and check
  `ColumnChart` with values below 1: its scale never goes under 1.

## Privacy

The table links usage to a person, so handle deletion on purpose, in **two separate places**:
`deleteAgents` in `lib/agents.ts` (deleting one agent) and the account deletion batch in
`routes/auth.ts`, which deletes the agents' `users` rows directly and relies on foreign keys to clean
up. Either delete the call rows as well (simplest, but past totals go down) or keep them with
`owner_id` and `conversation_id` cleared. To keep them, `agent_user_id` must not cascade on delete. The
agent's name is gone by then, so the page needs a "Deleted agent" label. Then check whether `siso-client/src/content/legal.ts` (sections 5 and 6)
still describes what admins can see.

## Questions for the owner

Suggested defaults are in brackets; use them if there is no answer.

1. Should costs stay in the totals after an agent is deleted? [Yes, without the owner or chat]
2. Should note summaries and handwriting be tracked too? [Not now, agents only as asked]
3. How long should call records be kept? [365 days]

## Done means

- [ ] Every request is recorded, including failures and retries, with agent ID, tokens and cost.
- [ ] A failure to record never stops or delays the agent's reply.
- [ ] The Costs tab shows the numbers, the charts and the list, plus empty, loading and error states.
- [ ] Only admins can read the new routes.
- [ ] Tests cover saved usage, missing usage, a retry, a failed call, a crash partway through a run,
      admin-only access, paging, pruning and deletion. `test/admin-agents.test.ts` shows how to mock
      OpenRouter; its mock has no `usage` yet.
- [ ] `bun backend:test`, `bun typecheck` and `bun lint` pass, and the tab is checked in a browser
      against the local backend.
- [ ] `docs/admin.md`, `docs/agents.md` ("Missing: token usage and cost per call") and `CLAUDE.md`
      are updated.

## Releasing, once the owner approves

1. `bun --cwd siso-backend db:migrate:remote`
2. `bun backend:deploy`, then check that
   `https://siso-backend.sisodev-com.workers.dev/health` returns `"status":"ok"`.
3. `cd siso-admin && vercel deploy --prod`, then open `https://admin.sisodev.com`. The owner signs in.
4. Have the owner send one message to an agent, and confirm the call appears with its tokens. Settle
   the cost unit here if you haven't yet.

Keep this order: the new backend writes to the new table, and the new tab needs the new routes.
