# AI agents

An agent is an AI assistant you create and then chat with like a person. The MVP is deliberately small: a persona (name, @username, description, instructions), a frog avatar, and replies from OpenRouter's Free Models Router (`openrouter/free`).

## How it works

- **An agent is a user.** Creating one inserts a bot account into `users` (`is_agent = 1`, its own `username`, a placeholder email `agent-<id>@agents.invalid`, and the `agent_only` password sentinel, so nobody can sign in as it) plus a row in `agents` (migration `0015_agents.sql`) with the owner, name, description, instructions, `color` and `eyes`. Because it is a user, the whole chat stack is reused unchanged: `conversations`, one `ChatRoom` Durable Object per chat, read receipts, the inbox, push notifications to the owner.
- **Private to the owner.** Agents never appear in user search (`is_agent = 0` filter), and `POST /chats/direct` answers `404` for anyone but the owner. An agent has no devices, so it never gets notifications or a `UserInbox`.
- **Replying.** When a message is sent to the agent, `ChatRoom.sendMessage` queues a reply (`agent_pending`, one row holding the newest seq) and sets a Durable Object alarm for now. The `alarm()` handler marks the message read as the agent (read ticks for the owner), loads the persona from D1, calls OpenRouter with the persona as the system prompt and the last 20 messages as history (the agent's own messages are `assistant` turns), and sends the answer through the normal `sendMessage` as the agent. Doing it in an alarm keeps the user's own send fast and survives the object being evicted. Several quick messages get one reply. The pending row is cleared before the work starts, so an error never causes a second reply.
- **Failures are visible.** If the model fails, the key is missing or the owner hit the reply limit, the agent sends a short apology instead of staying silent.
- **Limits.** 10 agents per account, 10 creations per hour, 60 replies per 15 minutes per owner (D1 rate limiter, `RATE_LIMITS`). Replies are capped at 1000 tokens and 4000 characters.

## API (`/api/v1/agents`, signed in)

- `GET /` lists your agents `{ agents: [{ userId, handle, name, description, color, eyes, createdAt }] }`. Instructions are never sent back.
- `POST /` creates one. Body `{ name, handle, description?, instructions?, color, eyes }`: `name` 1-40 characters, `handle` 3-20 of `a-z 0-9 _` (a leading `@` is dropped; same reserved words as usernames, `409` if taken), `description` up to 120, `instructions` up to 2000, `color` one of `blue purple green amber red sky`, `eyes` an integer 0-12. Returns `201 { agent }`; the client then opens a normal chat with `POST /chats/direct { peerUserId: agent.userId }`.
- `DELETE /:id` deletes the agent (`:id` is its `userId`), its chats and their rooms (`204`; `404` unless you own it).

Conversation summaries carry `peer.agent` (`{ name, color, eyes }`, else `null`) so clients draw the frog and show the agent's name instead of `@username`.

Deleting an account also deletes the agents it owns (`DELETE /auth/me`).

## Frog avatars

`siso-client/assets/frog-svg` holds the source art: `body.svg`, `waves.svg` and 13 eye sets in `eyes/` (indexes 0-12, which is the `eyes` value). `scripts/generate-frog.mjs` bundles them into `src/lib/frog-paths.ts` (run `node scripts/generate-frog.mjs` after changing the SVGs). `lib/frog.ts` `frogUri(eyes, ink, view)` builds an SVG `data:` URI (the eyes are cut out of the body with `fill-rule="evenodd"`), drawn by `expo-image`, so there is no new native module and it ships by OTA. `components/agent-avatar.tsx` is the round avatar and `AvatarBadge` takes an `agent` prop. The six colors live in `lib/frog.ts` (`AGENT_COLORS`); add an eye set by adding a numbered SVG, regenerating, and raising `AGENT_EYE_COUNT` in `siso-backend/src/lib/validation.ts`.

## Client

- `New chat` (`app/new-chat.tsx`) has the **Create new agent** card and **Your agents** (tap to chat, **Manage** to delete with a second tap to confirm).
- `app/agents/create.tsx` (`/agents/create`) is the form: color and eyes picker with a live preview, name, @username (follows the name until edited), description, instructions.
- `lib/agents-api.ts` and `store/agents-store.ts` (reset on sign-out) talk to the API.

## Deploying

1. `bun --cwd siso-backend db:migrate:remote` (adds `users.is_agent` and `agents`).
2. `bun backend:deploy`. `OPENROUTER_API_KEY` must be set (it already powers note summaries).
3. Deploy the web client and publish an OTA update (no native modules were added).

## Not in the MVP

Capabilities (web search, file analysis, code execution, memory), editing an agent after creating it, typing indicators, streaming replies, and agents in group chats. The admin dashboard still counts agent accounts as users.
