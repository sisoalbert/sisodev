# One-to-one realtime chat

Users find each other by username prefix or exact email address and chat in real time across iOS, Android, and Web.

## Architecture

- **D1 (`siso-db`)** — global user directory (`users`) and 1:1 conversation index (`conversations`, migrations `0006_chats.sql` and `0007_conversation_sync_version.sql`). Stores canonical pairs (`CHECK (user_a_id < user_b_id)`, `UNIQUE (user_a_id, user_b_id)`), last-message previews, read watermarks (`user_a_read_seq` / `user_b_read_seq`), and unread counts (`user_a_unread_count` / `user_b_unread_count`).
- **`ChatRoom` Durable Object (SQLite, WebSocket Hibernation)** — one instance per conversation (`CHAT_ROOMS.getByName(conversationId)`). Owns the authoritative `messages` table (`seq` autoincrement, idempotent `UNIQUE(sender_id, client_id)`), per-participant `read_seq`, in-room live fan-out, and per-user burst rate limiting (30 messages / 10s).
- **`UserInbox` Durable Object (SQLite, WebSocket Hibernation)** — one instance per user (`USER_INBOXES.getByName(userId)`). Pushes live inbox updates (`conversation.updated`, `conversation.read`, `conversation.deleted`) across tabs and devices, and issues/consumes single-use 30-second WebSocket authentication tickets so handshakes never leak long-lived session tokens or consume D1 writes.
- **D1 is only an index of the room.** After every send/read the `ChatRoom` computes a full snapshot (last message, both read seqs, both unread counts) under a monotonic `version` (`sync_state` table in the room) and writes it to D1 with `WHERE sync_version < ?`, so a slow older write can never overwrite a newer one. If a D1 write fails, the room remembers (`version > synced_version`) and repairs D1 on the next room access (open, history fetch, mark-read).
- Inbox state events (`conversation.updated`, `conversation.read`) carry the full per-recipient state plus that `version`; clients apply an event only if it is newer than the conversation's `syncVersion`, so out-of-order delivery cannot bring back stale previews or unread counts.
- **Push notifications** — after a send, `ChatRoom` checks whether the recipient has a socket open in the room (`getWebSockets("user:<id>")`). If not, it adds the message to the recipient's notifications (one collapsed entry per conversation, group key `chat:<conversationId>`) and pushes it to their devices in `waitUntil`, so the send is never slowed down. When a mark-read leaves the reader with no unread messages, the room marks that entry read. See `docs/notifications.md`.
- Both Durable Object classes configure `setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))` so 25-second client keepalive pings never wake idle DOs.

## User discovery & privacy

- `GET /api/v1/users/search?q=<query>` (rate-limited: 60 req/min per user):
  - Queries containing `@` after index 0 perform an **exact** normalized email lookup (`WHERE email = ?`).
  - Plain text or `@handle` queries perform an index-backed username prefix scan (`username >= prefix AND username < nextLexPrefix(prefix)`, min 2 chars, limit 20).
  - Only queries that reach the database spend rate-limit quota (empty or malformed queries return immediately).
  - Never returns other users' `email` addresses (only `{ id, username, avatarUrl }`), and always excludes the caller.

## Endpoints & WebSockets

- `GET /api/v1/chats` — list the signed-in user's conversations joined with live peer username and avatar.
- `POST /api/v1/chats/direct` — idempotently open/create a 1:1 conversation with `{ peerUserId }` and initialize its `ChatRoom` DO.
- `GET /api/v1/chats/:id` — single conversation summary (`404` for non-participants).
- `GET /api/v1/chats/:id/messages?beforeSeq=<n>&afterSeq=<n>&limit=<n>` — cursor pagination (`beforeSeq`) and reconnect catch-up (`afterSeq`).
- `POST /api/v1/chats/:id/messages` — REST send fallback (`{ text, clientId? }`).
- `POST /api/v1/chats/:id/voice` and `GET /api/v1/chats/:id/messages/:messageId/audio` — send and download a voice message (`docs/voice-messages.md`).
- `DELETE /api/v1/chats/:id/messages/:messageId` — delete one message for both participants (`204`; `403` for a message you may not delete, `404` when it is already gone).
- `PUT /api/v1/chats/:id/messages/:messageId/reactions` — `{ emoji, active }` adds or removes your emoji; returns `{ reactions, reactionsRev }` (`400` unless `emoji` is a single emoji, `404` for a missing message, `429` over 30 / 10s). Messages carry the same two fields. An agent's message about a note or reminder also carries `links` (`docs/agents.md`, Links to notes and reminders).
- `POST /api/v1/chats/:id/read` — REST mark-read fallback (`{ readSeq }`).
- `POST /api/v1/chats/ws-ticket` — mint a single-use 30-second scoped ticket (`{ scope: "inbox" }` or `{ scope: "room", conversationId }`).
- `GET /api/v1/chats/ws?ticket=...` — upgrade to `UserInbox` DO (validates `Origin` when present: allowed website origins, or the Worker's own origin, which is what React Native sends on every native handshake). These routes run before authentication, so failed attempts are rate-limited by IP (30/min) and the ticket's user id must be UUID-shaped and belong to an existing user (one D1 read) before any Durable Object is addressed, preventing unauthenticated DO creation or flooding.
- `GET /api/v1/chats/:id/ws?ticket=...` — upgrade to `ChatRoom` DO (validates `Origin`, ticket scope, and D1 membership).

## Deleting messages

Long-press a message → **Delete** (after Copy and Share), then confirm. It is a hard delete for both participants: no "message deleted" placeholder is left.

- **Who**: you can delete messages you sent. In an agent chat the owner can also delete the agent's messages. You cannot delete what another person sent you. `ChatRoom.deleteMessage` enforces this; the client only hides the button. A burst limit (30 / 10s per user) applies.
- **What goes**: the row in the room's `messages` (and the recording of a voice message, in R2), the preview, unread count and order in D1 (recomputed from what is left; `lastMessage` is `null` when nothing is), the recipient's entry in the notifications list if it still shows that message, and, in agent chats, the text, tool arguments and results in the traces (`agent_runs`) of the run that answered or posted it (timings, tokens and costs stay). The agent no longer sees it in its history, and a message deleted before the agent got to it is not answered. What the agent already saved to its memory or as reminders stays, and a push already shown on a device cannot be recalled.
- **Live updates**: the room broadcasts `message.deleted` and both inboxes get a `conversation.updated`. The room keeps the ids (never the text) of its last 200 deletions in `deleted_messages` and sends them in `room.ready` as `deletedMessageIds`, so a device that was offline drops its cached copies.
- **Client**: `store/chat-store.ts` `removeMessages` drops them and remembers the ids until the app closes, so a page requested before the deletion cannot bring one back. A message that failed to send is removed locally without asking. `components/delete-message-dialog.tsx` is the confirmation (built on the shared `components/confirm-delete-dialog.tsx`).
- Needs no D1 migration. Deploy the backend before the client.

## Reactions

Long-press a sent message for the emoji bar (the arrow opens the full grid); tap a reaction to add yours or take it back. Both people can react to any message, their own included.

- **Limits**: three different emojis per person per message; a fourth replaces their oldest (`withReaction` in `lib/chats.ts`, the same rules as the library's `toggleReaction`).
- **Storage**: `message_reactions` in the room, one JSON row per message, deleted with the message. No D1 writes, so reactions do not change the preview, the unread count or the order, and do not notify.
- **Live updates**: every change broadcasts `message.reactions` with the message's full set and `reactionsRev`, a number that only grows. `room.ready` carries the 100 newest changes as `reactionUpdates`, including emptied sets, for devices that were offline.
- **Client**: `handleReactionPress` in `app/chat/[id].tsx` shows the reaction at once (`showReactions`), sends requests one at a time, and takes the emoji back if the server refuses it. The store ignores updates with an older `reactionsRev`, and `mergeMessages` keeps the newer reactions of two copies.
- **Pills**: phones show who reacted as a small avatar (the frog for an agent). Web shows a count, because the library (7.2.0) draws the avatar as a `<button>` inside the pill's `<button>`.
- **Agents** put 👀 on messages they have read (`docs/agents.md`), and 👍 and 👎 on the reminders they post, where the owner's tap answers the reminder (`docs/automations.md`, Done or not).

## Account deletion

`DELETE /api/v1/auth/me` deletes the user's D1 `conversations` rows, purges every corresponding `ChatRoom` DO (`purgeRoom()`), notifies each peer's `UserInbox` (`conversation.deleted`), and purges the deleted user's `UserInbox` DO (`purgeInbox()`).

## Client flow (`siso-client`)

- `src/lib/chat-api.ts` — typed REST + WebSocket ticket helpers.
- `src/lib/chat-socket.ts` — `ReconnectingChatSocket` with fresh ticket minting on each connect, 25s `"ping"`/`"pong"` heartbeats, exponential backoff, and foreground/online reconnect triggers (on foreground an `OPEN` socket is probed with a ping and dropped if no answer arrives within 4s).
- `src/store/chat-store.ts` — Zustand store for conversations, threads, optimistic `pending`/`failed` bubbles, `clientId` reconciliation, `beforeSeq` pagination, and `afterSeq` reconnect sync (falls back to reloading the newest page if the gap is too large, so threads never have holes). Reset on sign-out in `_layout.tsx`.
- `src/hooks/use-chat-inbox.ts` — mounted in `RootNavigator` to keep inbox previews, unread counts, and read receipts live on all tabs.
- `src/app/(tabs)/index.tsx` — live **Messages** tab with conversation filtering and inline directory search.
- `src/app/new-chat.tsx` — dedicated **New chat** user search screen.
- `src/app/chat/[id].tsx` — 1:1 realtime chat built on `@kesha-antonov/react-native-chat` with single/double-check read ticks, unread separator, pagination, and offline REST fallback. Unacknowledged socket sends are re-sent with the same `clientId` when the socket reconnects (the server de-duplicates) and fail after 15s so they can be retried; read receipts are only sent while the screen is focused and the app is in the foreground (`hooks/use-screen-active.ts`). On web, `hooks/use-chat-composer.web.tsx` adapts the message box: one line tall and growing with its text, Enter sends and Shift+Enter adds a line (touch keyboards keep Enter as a new line), and the emoji panel closes when the box takes focus, because the library waits for a keyboard event that browsers never send.
- **Chimes** — `chat/[id].tsx` plays a short, soft two-tone chime (`lib/chat-sounds.ts`, `.web.ts`) when a message this device sent is acknowledged (the WS `message.created` echo for a `clientId` still awaiting its ack, or the HTTP fallback's response; at most once per `clientId`), and when a new message from the other person arrives over the socket while the screen is active. It never plays for messages sent from your other devices, late acks of failed sends, history or `afterSeq` sync loads, or duplicates already in the thread. The sound is defined once in `lib/chat-chime.ts` (`renderChime`): two sine notes, rising for send and falling for receive, `CHIME_DURATION_S` long (0.12 s; change that one constant to make it longer or shorter, but below ~60 ms it turns into a click).
  - **Web** renders `renderChime` into a Web Audio buffer at runtime: no file or package. Browsers keep the `AudioContext` suspended until the page has had a user gesture, so a chime that arrives before any click is skipped.
  - **iOS/Android** play `assets/sounds/chat-send.wav` and `chat-receive.wav` through `expo-audio` (`createAudioPlayer`). The WAVs are generated from the same function: after changing `lib/chat-chime.ts`, run `bun scripts/generate-chimes.mjs` in `siso-client`. The audio mode is `playsInSilentMode: false` (the iOS `ambient` category, so the silent switch mutes it; on Android, silent or vibrate mutes it) and `interruptionMode: 'mixWithOthers'` (music keeps playing, nothing is ducked, no Android audio focus). Recording or playing a voice message switches to another audio mode and `restoreChatAudioMode` puts this one back. The `expo-audio` config plugin in `app.json` asks for the microphone (voice messages, `docs/voice-messages.md`) and keeps background playback off.
  - Every audio error is swallowed. `expo-audio` is a native module, added in app version 1.3.0 (a new runtime): the chimes reach phones only with a 1.3.0 build, never by an OTA update to 1.2.0 builds.

## Deploying

1. Apply D1 migration remotely first: `bun --cwd siso-backend db:migrate:remote`
2. Deploy backend Worker + Durable Objects: `bun backend:deploy`
3. Deploy web client: `vercel --prod` (or `--force` after dependency upgrades)
4. Publish mobile OTA update (no native modules were added): `cd siso-client && bunx eas-cli update --branch production --environment production --message "Add realtime 1:1 chats" --non-interactive`
