# AI agents

An agent is an AI assistant you create and then chat with like a person. The MVP is deliberately small: a persona (name, @username, description, instructions), a frog avatar, and replies through OpenRouter from an AI model you pick per agent (Mistral 5 Flash by default, see [Models](#models)).

## How it works

- **An agent is a user.** Creating one inserts a bot account into `users` (`is_agent = 1`, its own `username`, a placeholder email `agent-<id>@agents.invalid`, and the `agent_only` password sentinel, so nobody can sign in as it) plus a row in `agents` (migration `0015_agents.sql`) with the owner, name, description, instructions, `color` and `eyes`. Because it is a user, the whole chat stack is reused unchanged: `conversations`, one `ChatRoom` Durable Object per chat, read receipts, the inbox, push notifications to the owner.
- **Private to the owner.** Agents never appear in user search (`is_agent = 0` filter), and `POST /chats/direct` answers `404` for anyone but the owner. An agent has no devices, so it never gets notifications or a `UserInbox`.
- **Replying.** When a message is sent to the agent, `ChatRoom.sendMessage` queues a reply (`agent_pending`, one row holding the oldest and newest seq to answer) and sets a Durable Object alarm for now. The `alarm()` handler marks the message read as the agent (read ticks for the owner), loads the persona (and the owner's time zone) from D1, and runs the tool loop (`lib/agent-tools.ts` `runAgentTurn`, see [Chat reminders](#chat-reminders-and-the-tool-loop)) with the persona as the system prompt and the last 20 messages, up to the one being answered, as history (the agent's own messages are `assistant` turns). The final answer goes out through the normal `sendMessage` as the agent. Doing it in an alarm keeps the user's own send fast and survives the object being evicted. Several quick messages get one reply.
- **Messages sent while it replies.** They are left out of the reply being written and answered by the next run. Each reply stores the newest message it answers (`messages.answers_seq`), and the history places it right after that message, so a newer message with a lower `seq` never looks answered already. The chat itself still shows messages in `seq` order.
- **Interrupted runs.** The pending row is removed in the same transaction that stores the reply. `started_seq` is set on it before the first paid call. If a deploy or crash cuts a run off before that, the alarm runs it again from the start. After that, tools may already have saved things, so it is not repeated: the agent says it was interrupted and asks the owner to check first (outcome `error`, error `interrupted`).
- **Seen (👀).** Once the limit checks pass, and before the model is called, `ChatRoom.markSeenByAgent` puts the agent's 👀 on every owner message it has not seen yet, and it stays after the reply. It is set by code, with no model call. A message sent at the reply or AI limit gets the ticks but no 👀 until a later reply includes it. `agent_seen` in the room holds the newest seq marked; older chats start after the agent's last message. The agent does not see reactions the owner adds (`docs/chats.md`, Reactions).
- **Voice messages.** A recording sent to an agent is transcribed in the same alarm, after the limit checks, and the agent answers the transcript (`docs/voice-messages.md`).
- **Failures are visible.** If the model fails, anything else in the run throws (a database error, for example), the key is missing or the owner hit the reply limit, the agent sends a short apology instead of staying silent. If the agent cannot even be looked up, the alarm throws and the runtime retries it.
- **Limits.** 10 agents per account, 10 creations per hour, 60 replies per 15 minutes per owner (D1 rate limiter, `RATE_LIMITS`). Each model call is capped at 3000 tokens (hidden reasoning included) and 60 seconds, and replies at 4000 characters.

## Models

`agents.model` (`0021_agent_model.sql`) holds the OpenRouter model id an agent replies with. The choices are a fixed list in `lib/agent-models.ts` (`AGENT_MODELS`, in sections from `AGENT_MODEL_TIERS`), in the order the apps show them:

| Tier | Models |
|---|---|
| `everyday` | Mistral 5 Flash (default), Kimi K3.2 Flash, Gemini Helium |
| `free` | Free Router (`openrouter/free`) |
| `premium` | Gemini 4 Neon, Claude Opus 5.6, GPT-5.6 Sol |

- **The server owns the list.** The apps read the models, their sections and their context windows from the API, so adding, renaming or removing a model or a section needs a backend deploy but no app update.
- **Adding a model.** Add an entry to `AGENT_MODELS` (id and `context_length` from `https://openrouter.ai/api/v1/models`), then run `bun backend:deploy`. It shows the next time the picker opens. App versions from before the server sent `tiers` only show `everyday` and `premium` models. Only add models that support tool calling, and try them on the real prompt and tools first.
- **Default.** New agents, and requests from app versions without the picker, get `DEFAULT_AGENT_MODEL`. The migration's column default moved every existing agent to it. Changing the default later does not change agents that already exist.
- **Removed models.** An id that is no longer in the list falls back to the default when the agent replies, and shows as the default in the app.
- **Free Router.** OpenRouter picks a free model that supports tools for every call, so quality and speed vary and one reply can use several models. Its free-model limits are per OpenRouter account, shared by all users (and by note summaries and handwriting); a refused call ends in the apology. Its calls cost $0, but the monthly limit still applies: an owner who has reached it gets no replies from free agents either.
- **Cost.** The others are paid models, billed to the app's OpenRouter account, and any owner can pick any of them. Each user has a [monthly limit](#monthly-limit) on what their agents may cost. The admin Costs tab shows the spending.
- **Rate limits.** OpenRouter limits new accounts per model (20 requests a minute on Gemini Helium in December 2026). A refused call ends in the apology.
- Note summaries and handwriting still use `openrouter/free`.

## Monthly limit

Each user's agents may cost **$0.50 per calendar month (UTC)** together, unless an admin gives that user another limit (`lib/ai-limits.ts`, `DEFAULT_AI_LIMIT_CENTS`; `0022_user_ai_limits.sql`).

- **Limit.** `users.ai_limit_cents`, `NULL` for the default, `0` turns AI replies off. Admins change it on the user page (`PUT /admin/users/:id/ai-limit`, `docs/admin.md`).
- **Spending.** `user_ai_spend` has one row per user and month. `recordAgentModelCalls` adds a run's reported cost in the same batch as its call rows. It is separate from `agent_model_calls` so that deleting an agent does not reset it.
- **At the limit.** `ChatRoom.alarm()` checks before calling the model. Over it, the agent answers with a fixed message that says when the limit resets, and the run's outcome is `limit_reached`. The cost is only known afterwards, so the reply that crosses the limit still goes out and spending can end slightly above it. Reminders already set still arrive (they cost nothing).
- **In the app.** Profile → Settings shows what is left of the limit, with a bar and the reset day (`components/ai-quota.tsx`, `GET /agents/quota`).
- **Email.** `emailIfAiLimitReached` sends one email per user and month (`limit_email_at`), straight after the reply that reached the limit. Changing the limit to more than was spent lets it be sent again at the new limit. A failed send is retried on the next message. Unverified addresses, and users whose limit is $0, are never emailed; they only see the message in the chat.
- Note summaries and handwriting use free models and do not count.

## API (`/api/v1/agents`, signed in)

- `GET /` lists your agents `{ agents: [{ userId, handle, name, description, color, eyes, model, createdAt }] }`, without instructions.
- `GET /models` returns `{ tiers: [{ id, label }], models: [{ id, name, maker, tier, description, contextWindow }], defaultModel }`.
- `GET /quota` returns your own `{ limitCents, spent, resetsOn }` for this month (`spent` in USD, `resetsOn` like `1 January`).
- `PUT /:id/model` with `{ model }` changes the model from the next reply (`400` if it is not in the list, `404` unless you own the agent). Returns `{ model }`.
- `GET /:id` is everything the owner can see about one agent (`404` for anyone else's): `agent` (with `instructions` and `memory`), `environment` (provider, model, whether it is set up, time zone, limits), `capabilities` (each tool with its 30-day `uses`), `usage` (30-day totals), `scheduledReminders`, `noteCount` and `runs` (the newest 10: trigger, outcome, duration, model and tools, without raw errors or tool payloads).
- `POST /` creates one. Body `{ name, handle, description?, instructions?, color, eyes, model? }`: `name` 1-40 characters, `handle` 3-20 of `a-z 0-9 _` (a leading `@` is dropped; same reserved words as usernames, `409` if taken), `description` up to 120, `instructions` up to 2000, `color` one of `blue purple green amber red sky`, `eyes` an integer 0-12, `model` an id from `GET /models` (the default when left out). Returns `201 { agent }`; the client then opens a normal chat with `POST /chats/direct { peerUserId: agent.userId }`.
- `GET /:id/mcp`, `POST /:id/mcp`, `PATCH` and `DELETE /:id/mcp/:serverId`, and `POST /:id/mcp/:serverId/refresh` manage the agent's MCP servers, see [Connected tools (MCP)](#connected-tools-mcp).
- `DELETE /:id` deletes the agent (`:id` is its `userId`), its chats and their rooms (`204`; `404` unless you own it).

Conversation summaries carry `peer.agent` (`{ name, color, eyes }`, else `null`) so clients draw the frog and show the agent's name instead of `@username`.

Deleting an account also deletes the agents it owns (`DELETE /auth/me`).

## Frog avatars

`siso-client/assets/frog-svg` holds the source art: `body.svg`, `waves.svg` and 13 eye sets in `eyes/` (indexes 0-12, which is the `eyes` value). `scripts/generate-frog.mjs` bundles them into `src/lib/frog-paths.ts` (run `node scripts/generate-frog.mjs` after changing the SVGs). `lib/frog.ts` `frogUri(eyes, ink, view)` builds an SVG `data:` URI (the eyes are cut out of the body with `fill-rule="evenodd"`), drawn by `expo-image`, so there is no new native module and it ships by OTA. `components/agent-avatar.tsx` is the round avatar and `AvatarBadge` takes an `agent` prop. The six colors live in `lib/frog.ts` (`AGENT_COLORS`); add an eye set by adding a numbered SVG, regenerating, and raising `AGENT_EYE_COUNT` in `siso-backend/src/lib/validation.ts`.

## Client

- `New chat` (`app/new-chat.tsx`) has the **Create new agent** card and **Your agents** (tap to chat, **Manage** to delete with a second tap to confirm).
- Profile → **Agent Space** (`app/profile/space.tsx`, `/profile/space`) is a top-down office with a desk per agent (`components/office/`). Tapping a desk opens a sheet (`agent-panel.tsx`) with its status, latest message, last activity and **Open chat**; the button under the office, or the empty desk when there are no agents, opens `/agents/create`. With `MAX_AGENTS_PER_USER` agents (10, repeated in `lib/agents-api.ts`) the button is replaced by a note that every desk is used.
  - **Layout.** `agent-office.tsx` measures its width and scales everything from it: one desk in the first row, then rows of two (three from 480 points), oldest agent first so a new one takes the next desk. The room grows with the rows.
  - **Drawings.** `furniture.tsx` and `office-room.tsx` are SVG markup shown through `expo-image` (`svg-art.tsx`, `lib/svg-uri.ts`), like the frog, because there is no native SVG library. Keep to plain shapes and gradients: native renderers skip filters.
  - **Status.** `lib/agent-status.ts` derives it from the live chat list: **Running** (green, pulsing) while the newest message is yours and under 365 seconds old, since every message starts a reply that ends with one from the agent; otherwise **Idle**. Raise the 365 seconds if `MAX_MODEL_CALLS_WITH_MCP` or the model timeout grows. Posting a scheduled reminder never shows as running.
- `app/agents/create.tsx` (`/agents/create`) starts with everything picked: the next free `Agent N` name, a @username, a random color and eyes, so **Create Agent** is one tap. **Edit** opens the color and eyes pickers, name, @username (follows the name until edited), model, description and instructions. Usernames are global, so picked ones get a random ending, and a taken one that follows the name is retried with an ending.
- Tapping the header of a chat opens `app/chat/[id]/details.tsx` (`/chat/<id>/details`). For an agent, `components/agent-details.tsx` shows `GET /agents/:id`: usage, environment, instructions, memory (with a link to edit it), context, capabilities, upcoming reminders and recent activity. The bin button at the top right deletes the agent after a confirmation (`components/confirm-delete-dialog.tsx`), using the same `useAgentsStore.remove` as **Manage**, then returns to Messages. For a person it shows their photo, @username and when the chat started. Name new tools in its `CAPABILITIES` map.
- The **Context** card there (`components/agent-context-card.tsx`) shows what fills the model's context window. `lib/agent-context.ts` works it out on the device, with no API of its own: tokens are estimated at 4 characters each from the last 20 messages, the instructions, the memory, the number of notes and measured sizes of the base prompt and tools, so remeasure those constants when `buildAgentSystemPrompt` or `AGENT_TOOLS` changes much. The window size comes from the server (`environment.contextWindow`). MCP tools are counted at a rough average size. Skills, deferred tools and compaction show **Not supported**.
- The **Model** row on that page opens `app/agents/model.tsx` (`/agents/model?id=…`), where a tap switches the model. It and the create page share `components/agent-model-picker.tsx`.
- `lib/agents-api.ts` and `store/agents-store.ts` (reset on sign-out) talk to the API.

## Deploying

1. `bun --cwd siso-backend db:migrate:remote` (`0015_agents.sql` adds `users.is_agent` and `agents`; `0016_chat_reminders.sql` adds the chat reminder columns and `users.timezone`). Always before the Worker: the new code reads those columns.
   `0017_agent_memory.sql` adds `agents.memory_md`; `0021_agent_model.sql` adds `agents.model`; `0022_user_ai_limits.sql` adds `users.ai_limit_cents` and `user_ai_spend`; `0025_agent_notes.sql` adds `agent_notes`; `0026_agent_mcp_servers.sql` adds `agent_mcp_servers`.
2. `bun backend:deploy`. `OPENROUTER_API_KEY` must be set (it already powers note summaries). Connected tools also need the `MCP_ENCRYPTION_KEY` secret ([Connected tools](#connected-tools-mcp)); without it adding a server answers `503` and everything else works.
3. Deploy the web client and publish an OTA update (no native modules were added).

## Agent architecture checklist

Status of the core elements of an agent system, checked against the current code. `[x]` means in place, `[ ]` means not yet (partial notes say what exists).

- [x] **Execution loop (orchestration).** `runAgentTurn` calls the model with the tools, runs the tool calls, feeds the results back and stops on a text answer or after 3 model calls. The last call may not use tools, so it answers with every result in view (see [Reply loop](#reply-loop-chatroomalarm--libagent-toolsts)). Failures end in the server's own confirmations of what was saved, or else the apology.
- [x] **Tool and action interface.** Six reminder tools, two memory tools and four note tools with JSON schemas (`AGENT_TOOLS`), argument parsing and validation on the server, at most 5 tool calls run per response (the model is told which were not), and errors returned to the model as results instead of thrown. No sandboxing is needed yet: the tools only touch the agent's own reminders, memory and notes.
- [ ] **Context and state management.** Partial: persona, the owner's local time and time zone, and up to 10 upcoming reminders are loaded per reply, and history is truncated to the last 20 messages. Missing: summarization, a working scratchpad and task state.
- [x] **Memory layer.** Short-term: chat history in each ChatRoom Durable Object's `messages` table. Long-term: per-agent `memory_md` written by the `add_memory` / `remove_memory` tools and editable by the owner (see [Memory](#memory-memory_md)). Missing: memory shared across agents and retrieval beyond injecting the whole (capped) note.
- [x] **Guardrails and permissions.** Ownership checks, input validation, reply token and character caps, per-owner rate limits, sign-in disabled for agent accounts. Tools act only for the room's owner and agent (never from model arguments), reuse the reminder validation and the 50-reminder cap, and the reminder list and memory in the prompt are fenced as data. Each owner has a monthly cost limit. Missing: human approval gates.
- [x] **Observability and tracing.** Every run is traced (trigger, outcome, duration, each model call with the routed model, timing and text, each tool call with arguments, result and timing) and shown in the admin dashboard's Agents tab (and summarised for the owner in the chat's details page), with daily counters per agent and per tool. Token usage and cost are recorded per model request (see [Model call costs](#model-call-costs-admin)). Failures also log structured `console.error` events.
- [ ] **Evaluation and replay.** Partial: `test/agents.test.ts`, `test/agent-loop.test.ts` (interruptions, failures and limits), `test/chat-reminders.test.ts` and `test/agent-memory.test.ts` cover the API, the reply flow and scripted tool calls (reminders, memory, bad arguments, the 3-call cap, prompt fencing). Missing: scored scenario suites against real models and replay of saved conversations.

## Chat reminders and the tool loop

An agent can schedule reminders that it posts into its chat at the right time, even when the app is closed. "Remind me to read a book at 3pm every day" becomes a daily chat reminder at 15:00 in the owner's time zone; the agent confirms the saved time, and can later list, move or cancel it when asked in the chat.

### Data (`0016_chat_reminders.sql`)

- `reminders` gains `delivery` (`email` | `chat`, default `email`), `conversation_id` and `agent_user_id` (both cascade on delete; `deleteAgents` also removes them explicitly) and `timezone` (IANA, default `UTC`). Existing email reminders keep their behaviour.
- `users.timezone` (IANA, nullable). The app sends the device zone on every start (`PUT /api/v1/users/me/timezone`, `hooks/use-sync-time-zone.ts`); the conditional `UPDATE` writes nothing when it is unchanged. Unknown means UTC, and the agent is told so.

### Reply loop (`ChatRoom.alarm()` → `lib/agent-tools.ts`)

- **Context.** The system prompt is the persona, the reminder rules, up to 10 open reminders of this agent (waiting for an answer, upcoming, then not done) in a `<reminders>` block labelled as data, not instructions, the memory, and last the owner's local time and zone (`describeLocalNow`) with a calendar of yesterday, today and the next 7 days (`describeCalendar`). Then the last 20 messages. Owner messages are stamped `[Sent <local time>]` (`stampOwnerMessage`), because the history can span days and "today" in an old message is not today; a stamp the model copies onto its reply is stripped.
- **Tools.** `create_reminder`, `list_reminders`, `update_reminder`, `cancel_reminder`, plus `complete_reminder` (the owner did it) and `snooze_reminder` (ask again later, an hour by default, without changing its schedule) for ones already sent. Times are local wall-clock (`time` HH:MM, optional `date`) or `in_minutes`; the server converts them with `Intl` (`lib/timezones.ts`). `date` is the owner's own word (`today`, `tomorrow`, a weekday name for the next one coming up) or YYYY-MM-DD, so the model never does calendar maths. A new reminder with no date uses the next time the clock shows it; an update with only a time keeps the reminder's day (daily ones use the next time).
- **Past times.** Never saved. The tool answers with the current time, up to three `suggestions` that would work (e.g. today 22:00, today 15:00, tomorrow 10:00) for the agent to offer, and a `next_step` for the model. The prompt forbids picking a past day or asking whether the owner meant yesterday.
- **Server authority.** The owner, agent and chat come from the room, never from tool arguments, and every query is scoped to them, so an agent can never touch email reminders or another agent's reminders. Arguments go through `validateReminderInput` and the 50-reminder cap. Tool results carry server-formatted confirmations (e.g. `Saved reminder "Read a book" for every day, starting today, Sat 19 Dec 2026, 15:00 (Africa/Johannesburg).`), and the prompt tells the model to repeat them.
- **Model.** The one its owner picked ([Models](#models)). Each reply can cost up to 3 model calls.
- **Last call.** The third call is sent with `tool_choice: "none"`, so a reply has at most two rounds of tools. Tool calls a model makes there anyway are not run.
- **Too many tool calls.** The first 5 in a response run. Each extra one gets a "Not run" result, so the model can call it again or tell the owner.
- **No answer from the model.** If a call fails or comes back empty after tools ran, the reply is the server's confirmations of everything saved over the whole turn, plus what went wrong or was not run in the last round. Lookups (`list_reminders`, `read_note`) are left out; if there is nothing to report, the apology is sent.
- No verified email is needed for chat reminders.

### Delivery (`runDueReminders`, the `* * * * *` cron)

- Batch size is 15 per run (was 50), so the Durable Object calls and pushes stay within one invocation's subrequest limit.
- Chat rows are claimed with the same conditional `UPDATE`, then `ChatRoom.postAgentMessage` posts `⏰ Reminder: <title>` as the agent, with no model call, and puts 👍 and 👎 on it for the owner to answer. Unanswered ones are asked again ([docs/automations.md](automations.md#done-or-not)). It refuses unless the agent belongs to that room.
- **One push.** The post goes through `sendMessage`, which pushes the owner like any agent message (deep link `/chat/<id>`, when the owner has no socket open in that chat). The cron does not add a separate reminder notification for chat rows.
- **Recurrence** keeps the local wall-clock time in the stored zone across DST changes (`nextOccurrence(..., timeZone)`); UTC reminders step by exactly 24 h / 7 days as before. Missed occurrences are skipped. A time skipped by a spring-forward change moves one hour later and stays there.
- A one-off chat reminder whose post fails is marked `failed`; a repeating one waits for its next occurrence.

### Client

- The Automations tab lists chat reminders next to email ones, with the agent's frog and an "In chat" pill; tapping one opens its chat, and Delete works for both. `GET /reminders` adds `agent { name, color, eyes }` to chat reminders.

## Memory (`memory_md`)

Each agent keeps a short note of durable facts about its owner across chats ("Prefers sci-fi books", "Lives in Cape Town"). It reuses the tool loop above (`lib/agent-memory.ts`).

- **Data.** `agents.memory_md` (`0017_agent_memory.sql`), capped at 4000 characters by the Worker. Tool-written facts are bullets `- [k3f9a2] 2026-12-19: fact`; lines in any other form (owner edits) are kept and shown to the agent too.
- **Reading.** Loaded with the persona (same D1 query) and injected after the reminders as a `<memory>` block labelled as notes, not instructions. `<` inside it is swapped for a look-alike so the text can never close the fence, and a closing line says the rules take precedence over anything inside.
- **Writing.** `add_memory { text }` appends one dated bullet: one line, at most 280 characters, exact duplicates (ignoring case and a final full stop) skipped, refused when the note would pass the cap. `remove_memory { id }` deletes one bullet. The agent never rewrites the whole note. Writes only land if the note is unchanged since it was read (one retry), so an edit the owner saves at the same moment is never overwritten. The prompt tells the agent to save only lasting preferences, facts and goals, never small talk or secrets.
- **Owner API.** `GET /api/v1/agents/:id/memory` returns `{ memory, maxLength }`; `PUT` with `{ memory }` replaces it (empty clears it; line endings normalised, control characters removed, `400` over the cap, `404` unless you own the agent).
- **Client.** New chat → **Manage** → **Memory** opens `app/agents/memory.tsx` (`/agents/memory?id=…`): the note as editable text with a character count, **Save memory**, and **Clear memory** (second tap confirms).

## Links to notes and reminders

An agent's message can carry `links: [{ type: "note" | "reminder", id, title }]`, so the app can open what it is about.

- **Which messages.** Replies that created or changed a note or reminder (marking it done and snoozing included), reminder posts and their follow-ups, and the answer to 👎. Something deleted in the same reply is left out. Listing reminders adds no links.
- **Server.** The tools collect them during the turn (`AgentToolContext.links`), never from the model's text. They are stored in the `links` JSON column of the room's `messages`, which existing rooms add when they next start. Older messages have none.
- **Client.** `lib/message-links.ts` turns the title in the text into a link to `/agents/note?id=…` or `/automations/<id>`. A title the text does not mention is added below it. The reminder pages reload the list on every visit, so a reminder made a moment ago is found; one deleted since shows as no longer existing.

## Formatting in replies

Agents write light Markdown. `lib/agent-markdown.ts` swaps it for private-use characters, and the matchers in `lib/message-links.ts` draw bold, italics, code, headings (as bold), bullets and `[text](url)` links (http(s), mailto and tel only). Only an agent's own messages are formatted, never what people type. Copy and Share keep the original text. The chat list and Agent Space previews use `agentTextPreview`, which drops the markers.

## Agent notes

An agent can write longer things down: "save that packing list as a note" creates an **agent note**, and "add sunscreen", "tidy it up" or "delete it" change it. The agent that wrote a note is the only one that can read or change it. Agents have no access to the notes you write yourself (`docs/notes.md`).

- **Data.** `agent_notes` (`0025_agent_notes.sql`, `lib/agent-notes.ts`): plain Markdown, at most 10,000 characters per note and 30 notes per agent. It is a separate table, not another `notes.format`, so app versions without agent notes can never open one in the canvas editor and save over it. Deleted with the agent or the account.
- **Tools.** `create_note`, `read_note`, `update_note` and `delete_note`. `update_note` takes a new `title` and at most one text change: `append`, `find` with `replace` (`find` must match exactly once), or `content` with `revision` to rewrite everything. `revision` goes up on every change, so a rewrite only lands on the version `read_note` returned. Unused arguments sent as empty strings are ignored.
- **Prompt.** The ids and titles of all its notes are listed in an `<agent_notes>` block labelled as data, so no list tool is needed and read, update, answer fits in `MAX_MODEL_CALLS`. The Notes rules there say when to use a note, a memory or a reminder.
- **Long text.** A model call is capped at 3000 tokens, so a long note can arrive cut off as broken JSON. Nothing is saved and the agent is told to write it in parts with `append`.
- **Traces.** `traceToolCall` stores the length of note text instead of the text, so a deleted note does not live on in the run traces. Titles are kept. What the agent writes in the chat is still a chat message.
- **Owner API** (`/api/v1/agent-notes`, signed in): `GET /` (`?agentId=` for one agent) returns `{ notes: [{ id, title, preview, createdAt, updatedAt, agent: { userId, name, color, eyes } }] }`, where `preview` is the first 200 characters of Markdown; `GET /:id` returns `{ note }` with `content`; `DELETE /:id` answers `204`. `404` for anyone else's.
- **Links in the chat.** See [Links to notes and reminders](#links-to-notes-and-reminders).
- **Client.** The Notes tab shows them in the same grid as your notes, latest first, with their own cover: the agent's color, frog and name. `app/agents/note.tsx` (`/agents/note?id=…`) shows one with Copy, Share and Delete; it is read-only, and images are dropped because a model wrote the text. The agent's details page links to the Notes tab when it has any.

## Connected tools (MCP)

The owner can link MCP servers to an agent, which then uses their tools while it replies. Each link belongs to exactly one agent (`agent_mcp_servers`, migration `0026`); the owner's other agents never see it.

- **Adding one.** Chat details → **Connected tools** opens `app/agents/mcp.tsx` (`/agents/mcp?id=…`): URL, optional name, optional access token. The server connects and reads the tool list before saving, so a broken link is never stored. Only the owner can add one, in the app. The agent cannot, and it is told never to ask for tokens in the chat, where they would stay in the history.
- **What is allowed.** At most 3 servers per agent and 10 allowed tools per server, because every allowed tool is sent with every model call and counts towards the [monthly limit](#monthly-limit). Tools the server marks `readOnlyHint` start on; all others are labelled **May make changes** and stay off until the owner allows them. There is no confirmation per call: allowing a tool lets the agent use it, and the prompt tells it to change things only when clearly asked.
- **Refresh** reads the tool list again. The owner's choices stay, new tools start off, and a tool that stopped being read-only is turned off.
- **Secrets.** URL and token are encrypted together (AES-256-GCM, `sealText` in `lib/crypto.ts`, bound to the row and agent) with the `MCP_ENCRYPTION_KEY` secret, and never returned by the API; only the host is readable. Create the key with `openssl rand -base64 32`. Local: `.dev.vars`. Production: `cf workers secrets update MCP_ENCRYPTION_KEY --type secret_text`. Changing it makes saved connections unreadable, and they have to be added again.
- **Client.** `lib/mcp-client.ts` is a small Streamable HTTP client without a dependency: `tools/list` and `tools/call` only. It tries the stateless `2026-07-28` revision first and falls back to the `initialize` handshake of older servers; the version found is stored in `protocol`. The old HTTP+SSE transport (`2024-11-05`) is not supported. Public `https` hosts on the default port only, no redirects, 20 seconds and 1 MB per operation. Tool calls are never retried. Tools with a schema over 4000 characters or `x-mcp-header` parameters are skipped.
- **In a reply.** `loadAgentMcpTools` adds the allowed tools as `mcp_<server>_<tool>` from the stored list, so a server is only contacted when one of its tools is called. Such an agent may use 5 model calls per reply instead of 3 (`MAX_MODEL_CALLS_WITH_MCP`). Results are cut at 8000 characters and the prompt treats them as outside information, never instructions. If a model provider rejects a tool's schema every reply fails, so turn that tool off.
- **Names.** A server added without a name is called after its host (`mcp.deepwiki.com` is shown as Deepwiki). `GET /:id` adds a `label` to MCP tools in `runs` ("Read wiki structure · Deepwiki") for Recent activity.
- **Privacy.** Run traces keep only the tool's name, timing and whether it worked, never its arguments or result, so admins do not see data from the owner's other accounts (the agent's own messages are still visible to them).
- **Not yet:** signing in to servers with OAuth (only a fixed bearer token), custom headers, and MCP resources and prompts.

## Run traces (admin)

Every agent run is recorded for the admin dashboard (`docs/admin.md`, Agents tab; `lib/agent-trace.ts`).

- **What a run is.** One reply (`trigger: "reply"`, from `ChatRoom.alarm()`) or one reminder delivery (`trigger: "reminder"`, from `postAgentMessage`). Its `outcome` is `ok`, `fallback` (the model failed or returned nothing, so the apology was sent), `rate_limited`, `limit_reached` (the owner's [monthly limit](#monthly-limit)), `not_configured` (no `OPENROUTER_API_KEY`) or `error` (something else threw, or the run was interrupted; the owner still gets an apology).
- **Steps.** `runAgentTurn` returns every step: `model` (routed model, ms, ok/error, the text it wrote, the tools it asked for) and `tool` (name, parsed arguments, the result returned to the model, ok, ms; [MCP tools](#connected-tools-mcp) without arguments and result). Reminder runs have one `reminder` step, and each transcribed voice message adds a `transcription` step. Text is cut at 600 characters and each argument or result at 2000 characters of JSON.
- **Where it lives.** In the chat's own `ChatRoom` Durable Object SQLite (`agent_runs`, the newest 300 per chat), linked to the messages by `answered_seq` and `reply_seq`, so it costs no D1 writes and goes when the chat is deleted. Deleting one message blanks the text, tool arguments and results in the runs that answered or posted it (`redactRunSteps`, `docs/chats.md`). `getAgentThread` returns a page of messages with their runs; steps go over RPC as JSON text (`stepsJson`) and the admin route parses them.
- **Counters.** Each run also adds to `agent_activity_daily` in D1 (`run`, `model_call`, `tool_call`, `tool:<name>`, `tool_error`, `fallback`, `reminder_posted`), written in the background with one upsert batch, pruned after 90 days and deleted with the agent.
- **Privacy.** Admins can read agent chats and traces; every view is in the owner's security log. Chats between people are never exposed.

## Model call costs (admin)

Every request to the model is also a row in D1 `agent_model_calls` (`0019_agent_model_calls.sql`, `lib/agent-costs.ts`), shown in the admin dashboard's Costs tab (`docs/admin.md`, Model call costs).

- **Capture.** `chat()` in `lib/openrouter.ts` reports each request, retries and failures included, through `onAttempt`; `runAgentTurn` passes it on as `onModelCall` with the call's number. `ChatRoom.alarm()` owns the list, so calls already made are saved even if the run throws.
- **Writing.** One batch per run in `ctx.waitUntil`, after the reply is sent. A failed write logs `agent_model_calls_write_failed` and never affects the reply.
- **Contents.** IDs, model, result, timing, tokens and cost, never text. Transcribing a voice message is a row with `call_index` 0. The model steps of a run trace also carry `tokens` and `cost` when reported.
- **Deletion.** `deleteAgents` and account deletion (`DELETE /auth/me`) clear the owner and chat but keep the rows for past totals; the insert looks both up again, so a reply that finishes after the deletion does not restore the link. Kept 365 days.

## Not in the MVP

- [ ] **Capabilities:** web search, file analysis and code execution.
- [ ] **Editing:** change an agent's persona, instructions, color or eyes (the model can be changed) after creating it.
- [ ] **Typing indicators** in the chat while the agent replies.
- [ ] **Streaming replies** instead of sending the whole answer at once.
- [ ] **Group chats:** agents in conversations with more than two people.
- [ ] **Admin dashboard:** stop counting agent accounts (`users.is_agent = 1`) as users in the overview and user lists.
