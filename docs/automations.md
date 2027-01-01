# Automations (reminders)

The MVP automation is a **reminder**: a short title (plus optional notes) that reaches its owner at
a chosen time by push notification, alarm or email, either once or repeating daily or weekly. It runs entirely on Cloudflare:
a Cron Trigger wakes the Worker every minute, and the Worker sends whatever is due. Each reminder
that fires is also added to the owner's notifications list (`notifyUsers` in
`lib/notifications.ts`, see `docs/notifications.md`).

## Notification types

| `notify` | What happens |
| --- | --- |
| `push` | a push notification |
| `alarm` | the phone rings by itself (`docs/alarms.md`); a push only when no phone has the alarm set |
| `email` | an email |
| `all` | email and push: reminders from before the choice, and older apps. Kept until changed |

The form (`components/notify-picker.tsx`) always offers push and alarm in the phone app, with a
button to allow them. A browser offers push only once it is allowed there, and never alarms, except
for the type a reminder already has. Chat reminders have no type.

AI agents can also create **chat reminders** from their chat. The same cron posts those into the
agent's chat as the agent instead of emailing them; see [docs/agents.md](agents.md#chat-reminders-and-the-tool-loop).

## How it works

```
Automations tab ──POST /api/v1/reminders──▶ D1 `reminders` (status = scheduled)
                                                     │
Cron Trigger "* * * * *" ──▶ Worker `scheduled()` ──▶ runDueReminders(now)
                                                     │  1. SELECT due rows (LIMIT 15)
                                                     │  2. claim each with a conditional UPDATE
                                                     │  3a. other rows: list + push, then one
                                                     │      Resend batch for the emailed ones
                                                     │  3b. chat rows: ChatRoom.postAgentMessage
                                                     ▼
                                     owner's inbox / the agent's chat
```

- **Config is code**: the trigger is `triggers.scheduled({ schedule: "* * * * *" })` in
  `siso-backend/cloudflare.config.ts`. `cf deploy` publishes it with the Worker; there is no
  separate dashboard step.
- **Handler**: `src/index.ts` exports `{ fetch, scheduled }`. `scheduled` calls
  `runDueReminders(env, new Date(controller.scheduledTime))` from `src/lib/reminders.ts` and logs
  `{"event":"reminders_run", due, sent, failed, skipped, pushed, posted}` when anything was due.
- **At-most-once delivery**: each due row is claimed with
  `UPDATE … WHERE id = ? AND remind_at = ? AND status = 'scheduled'` before any email is sent, so
  overlapping runs never send the same occurrence twice. If the email fails, a one-off reminder is
  marked `failed` (the app shows it) and a repeating one simply waits for its next occurrence.
- **Repeats**: daily/weekly reminders keep their wall-clock time in the reminder's `timezone`
  (`nextOccurrence` with `lib/timezones.ts`), so they survive daylight-saving changes. Reminders
  created in the Automations tab are in UTC, which is a plain 24 h / 7 day step. After an outage,
  missed occurrences are skipped (one delivery, then the next future slot).
- **Only verified emails** are ever sent to: creating a reminder needs a verified email (403
  otherwise), and the cron skips (marks `failed`) email reminders of accounts that are not
  verified. Chat reminders do not need a verified email.
- **Batching**: up to 15 reminders per run (`REMINDER_BATCH_SIZE`). The email ones go out in one
  `POST https://api.resend.com/emails/batch` (`sendEmailBatch` in `lib/email.ts`); each chat one is
  a Durable Object call that also pushes, so the batch is kept small to stay within one
  invocation's subrequest limit. Anything beyond 15 is picked up the next minute.
- **Email content**: `reminderEmail()` HTML-escapes the user's title and notes. The subject is
  `Reminder: <title>`; titles are collapsed to one line on input.

## Done or not

`status` says whether a reminder was sent; `outcome` says whether the owner did it (`lib/reminder-outcomes.ts`). Sending one sets `outcome = 'waiting'`. Three things answer it, all through `markReminderDone` / `keepReminderWaiting`:

- **👍 or 👎 on the agent's message.** The agent puts both on its own post, so one tap answers. 👍 is done; taking it back opens the reminder again. 👎 plans the next follow-up and the agent says when (once per message, no model call). Giving one takes back the other. The room links messages to reminders in `reminder_posts`, with the reminder's `last_sent_at` as the occurrence, so yesterday's message never answers today's reminder. If D1 cannot save the answer, the reaction is undone and the request fails with 503.
- **Telling the agent**: the `complete_reminder` and `snooze_reminder` tools (`docs/agents.md`).
- **The Automations tab**: Mark done.

**Follow-ups** (chat reminders only) are posted by `runReminderFollowUps`, which the cron runs after `runDueReminders`. The agent asks again after an hour, up to `MAX_FOLLOW_UPS` (3) times; an hour after the last one the reminder becomes `missed`, silently. None is planned between 22:00 and 07:00 in the owner's time zone (it moves to 07:00), and none at or after the next time a repeating reminder is due. A time the owner picks is used as it is. Email reminders wait for an answer without follow-ups.

**Repeating reminders** are answered per time. When the next one is sent, the previous answer moves into `done_count` or `missed_count` (no answer counts as missed). A new time from an edit clears the outcome.

## Data

`migrations/0009_reminders.sql`:

| column | notes |
| --- | --- |
| `id`, `user_id` | `user_id` cascades on account deletion |
| `title` | 1–120 chars, single line |
| `notes` | up to 1000 chars |
| `remind_at` | ISO 8601 UTC (`Date#toISOString`), so string order is time order; next send time |
| `repeat` | `none` \| `daily` \| `weekly` |
| `status` | `scheduled` \| `sent` \| `failed` |
| `last_sent_at` | when the last email went out |
| `delivery` | `email` \| `chat` (`0016_chat_reminders.sql`) |
| `notify` | `push` \| `alarm` \| `email` \| `all` (`0026_reminder_notify.sql`) |
| `alarm_session_id` | the session of the phone that has the alarm set, or `NULL` |
| `conversation_id`, `agent_user_id` | chat reminders only: the chat and the agent that posts |
| `timezone` | IANA zone repeats keep their local time in, default `UTC` |

| `outcome`, `outcome_at` | `waiting` \| `done` \| `missed`, or `NULL` before it was sent (`0023_reminder_outcomes.sql`) |
| `follow_up_at`, `follow_ups` | when the agent asks again, and how often it has since the last answer |
| `done_count`, `missed_count` | earlier times of a repeating reminder; the latest is in `outcome` |

`idx_reminders_due (status, remind_at)` keeps the every-minute scan cheap.

## API

All routes need auth (bearer or cookie + CSRF on mutations), like notes.

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| `GET` | `/api/v1/reminders` | | `{ reminders }`, upcoming (soonest first) then finished |
| `POST` | `/api/v1/reminders` | `{ title, notes?, remindAt, repeat?, notify? }` | `201 { reminder }`; 403 if email unverified; 409 over 50 reminders |
| `PATCH` | `/api/v1/reminders/:id` | any of `title`, `notes`, `remindAt`, `repeat`, `notify` | `{ reminder }`; a new `remindAt` sets `status` back to `scheduled`; 409 for `notify` on a chat reminder |
| `PUT` | `/api/v1/reminders/alarms` | `{ alarms: [{ id, remindAt }] }` | `204`; every alarm this phone has set |
| `PUT` | `/api/v1/reminders/:id/outcome` | `{ done }` | `{ reminder }`; marks it done or opens it again; 409 for a repeating one that has not been sent yet |
| `DELETE` | `/api/v1/reminders/:id` | | `204` |

`remindAt` must be in the future (60 s of clock skew allowed) and within a year.

## Client

- `siso-client/src/app/(tabs)/automations.tsx` (the Automations tab, `/automations`): sections
  by state (`reminderState` in `lib/reminder-format.ts`): Waiting for you, Upcoming, Not done,
  Couldn't send and Done, with a Mark done button on the unanswered ones. It reloads on every
  visit, because reminders also change in the chats. Tap a reminder for its details, where it can
  be edited or deleted. A + button opens the create page, and a prompt asks to verify the email
  first when the account is not verified.
- `siso-client/src/app/automations/create.tsx` (`/automations/create`, pushed sub page inside the
  signed-in guard): a title, quick time presets (In 1 hour, This evening / Tomorrow 6 PM,
  Tomorrow 9 AM, Next week), *Pick a time* for any day and time, a Once / Daily / Weekly control and
  the notification type. Saving adds the reminder to the
  store, plays the happy creature animation (`docs/creature-animations.md`) and goes back to the
  list when it ends or on Done. The day and time
  are picked in `components/date-time-field.tsx` (`@expo/ui`; Android has a dialog for each) and
  `.web.tsx` (the browser's own input).

- `siso-client/src/app/automations/[id]/index.tsx` (`/automations/<id>`, opened by tapping a
  reminder in the list): its notes as rich text (Markdown, with tappable web, mail and phone links,
  drawn by `ReadOnlyText`; images show as links), status and time, repeat, how it is delivered (a chat reminder links to
  its agent's chat), how often a repeating one was done, when it was created, plus Mark as done, Edit and a two-tap Delete.
- `siso-client/src/app/automations/[id]/edit.tsx` (`/automations/<id>/edit`): name, notes, time and
  repeat. It sends only the changed fields, so keeping the time never reschedules anything; a
  finished reminder needs a new time to run again.

Create and edit share `components/reminder-form.tsx`. Both `[id]` pages read the reminder from the
store with `hooks/use-reminder.ts`, which loads the list on every visit (chat messages link here)
(`components/reminder-missing.tsx` covers loading, errors and deleted reminders).

Data goes through `lib/reminders-api.ts` and the `useRemindersStore` Zustand store (reset on
sign-out in `_layout.tsx`).

## Running and testing with the `cf` CLI

```bash
bun --cwd siso-backend db:migrate:local      # applies 0009_reminders.sql locally
bun backend                                  # cf dev on http://localhost:5173
```

Fire the cron by hand while `cf dev` runs (without a `RESEND_API_KEY` in `.dev.vars`, emails are
printed to the console instead of sent):

```bash
curl -X POST "http://localhost:5173/cdn-cgi/local/explorer/api/local/scheduled?worker=siso-backend" \
  -H 'Content-Type: application/json' -d '{"cron":"* * * * *"}'
```

Tests: `bun --cwd siso-backend vitest run test/reminders.test.ts` covers the API, the claim
logic, repeats, failures, unverified accounts and the exported `scheduled` handler.

## Deploying

```bash
bun --cwd siso-backend db:migrate:remote     # creates the reminders table
bun backend:deploy                           # cf deploy: Worker + Cron Trigger
```

Then deploy the web client. Cost on the free plans: one Worker invocation and one indexed D1 read
per minute (≈1,440/day); Resend's free tier allows 100 emails/day, which is the real limit.

## Next steps

- A per-user time zone so repeats keep their local time across DST.
- Other automation types (e.g. a daily notes digest) can reuse the same `scheduled` handler.
