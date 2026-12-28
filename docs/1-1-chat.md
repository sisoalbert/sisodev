# 1:1 Chat

Realtime one-to-one direct messaging for iOS, Android and Web. Two people find each other by username or exact email, and talk instantly with live delivery, persisted history, unread counts and read receipts.

This is the full feature guide. [`chats.md`](./chats.md) is the shorter endpoint reference.

## Contents

1. [What users can do](#what-users-can-do)
2. [Architecture](#architecture)
3. [Data model](#data-model)
4. [Message and read-receipt flow](#message-and-read-receipt-flow)
5. [Consistency model](#consistency-model)
6. [Authentication and security](#authentication-and-security)
7. [API reference](#api-reference)
8. [WebSocket protocol](#websocket-protocol)
9. [Limits](#limits)
10. [Client](#client)
11. [Account deletion](#account-deletion)
12. [Running, testing and deploying](#running-testing-and-deploying)
13. [Troubleshooting](#troubleshooting)
14. [Known limitations](#known-limitations)

## What users can do

- **Find people** by username prefix (`ali` or `@ali`, at least 2 characters) or by exact email address. Search results never include anyone's email.
- **Start a chat instantly.** Picking a person opens (or reuses) the one conversation between the two of them. There is no request or approval step.
- **Message in realtime.** Messages appear on the other side immediately, on every device and tab that is signed in.
- **See history.** Messages persist, load newest first, and older pages load on demand.
- **See unread counts** on the Messages tab, kept in sync across devices.
- **See read receipts.** Your messages show one check when sent and two checks once the other person has read them.
- **Keep working through bad connections.** Messages are queued locally, re-sent automatically after a reconnect without creating duplicates, and fall back to plain HTTP when the socket is down.

## Architecture

```mermaid
flowchart LR
    Client["Expo client (iOS / Android / Web)"]

    subgraph Worker["siso-backend (Cloudflare Worker + Hono)"]
        UsersAPI["/api/v1/users/search"]
        ChatsAPI["/api/v1/chats/*"]
        WSGate["WebSocket gate (ticket + Origin check)"]
    end

    D1[("D1: users + conversations index")]
    Inbox["UserInbox DO (one per user)<br/>tickets + live inbox push"]
    Room["ChatRoom DO (one per conversation)<br/>messages + read marks + live fan-out"]

    Client -- "REST" --> UsersAPI
    Client -- "REST" --> ChatsAPI
    Client -- "WSS ?ticket=" --> WSGate
    UsersAPI --> D1
    ChatsAPI --> D1
    ChatsAPI -- "RPC" --> Room
    ChatsAPI -- "RPC (issue ticket)" --> Inbox
    WSGate -- "RPC (consume ticket)" --> Inbox
    WSGate -- "101 upgrade" --> Inbox
    WSGate -- "101 upgrade" --> Room
    Room -- "versioned snapshot" --> D1
    Room -- "RPC notify" --> Inbox
```

### Who owns what

| Layer | Owns | Why |
| :--- | :--- | :--- |
| **D1** | The user directory and the conversation index: the two participants, last-message preview, read positions, unread counts. | Cross-user queries (search, listing a user's chats joined with the peer's live username and avatar) belong in a shared database. |
| **`ChatRoom` Durable Object** | The authoritative message log, each participant's read position, and live fan-out for one conversation. | One writer per conversation gives strong ordering and idempotency, and delivery is a few milliseconds. |
| **`UserInbox` Durable Object** | One user's live inbox socket and their single-use WebSocket tickets. | Keeps the Messages tab live when no room is open, syncs badges across devices, and keeps short-lived tickets off D1's write budget. |

Both Durable Objects use SQLite storage and the WebSocket Hibernation API. They answer the client's `"ping"` with `"pong"` at the edge (`setWebSocketAutoResponse`), so idle keepalives do not wake them or cost duration.

**D1 is only an index of the room.** The room is the source of truth for messages and read state; D1 can always be rebuilt from it (see [Consistency model](#consistency-model)).

## Data model

### D1: `conversations` (migrations `0006_chats.sql`, `0007_conversation_sync_version.sql`)

| Column | Meaning |
| :--- | :--- |
| `id` | Conversation id, also the `ChatRoom` name |
| `user_a_id`, `user_b_id` | The two participants, canonical order (`user_a_id < user_b_id`), `UNIQUE` pair, `ON DELETE CASCADE` |
| `last_message_id/seq/text/sender_id/at` | Preview of the newest message (text truncated to 200 characters) |
| `user_a_read_seq`, `user_b_read_seq` | Each participant's read position |
| `user_a_unread_count`, `user_b_unread_count` | Each participant's unread total |
| `sync_version` | Monotonic version of the last snapshot written by the room |
| `created_at`, `updated_at` | Timestamps; `updated_at` follows the newest message |

The canonical ordering plus the unique constraint make `POST /chats/direct` race-free: it is one `INSERT … ON CONFLICT DO NOTHING` followed by a `SELECT`, so Alice→Bob and Bob→Alice resolve to the same row.

### `ChatRoom` SQLite (per conversation)

| Table | Contents |
| :--- | :--- |
| `room_meta` | Conversation id and both participant ids |
| `participants` | `user_id`, `read_seq`, `read_at` |
| `messages` | `seq` (autoincrement, defines order), `id`, `client_id`, `sender_id`, `text`, `created_at`. A unique index on `(sender_id, client_id)` where `client_id` is set makes retries idempotent. |
| `sync_state` | `version` (bumped on every send or read change) and `synced_version` (last version confirmed written to D1) |

### `UserInbox` SQLite (per user)

`ws_tickets (token_hash, scope, expires_at_ms)`: only the SHA-256 of each ticket secret is stored.

## Message and read-receipt flow

```mermaid
sequenceDiagram
    participant A as Alice
    participant W as Worker
    participant R as ChatRoom DO
    participant D as D1
    participant I as Bob's UserInbox DO
    participant B as Bob

    A->>W: POST /chats/ws-ticket {scope:"room", conversationId}
    W-->>A: {ticket, expiresAt}
    A->>W: GET /chats/:id/ws?ticket=...
    W->>R: upgrade (trusted user headers)
    R-->>A: room.ready {myReadSeq, peerReadSeq, lastSeq}

    A->>R: message.send {text, clientId}
    R->>R: one transaction: insert message, advance Alice's read position, bump version
    R-->>A: message.created
    R-->>B: message.created (if Bob has the room open)
    R->>D: write snapshot (only if version is newer)
    R->>I: conversation.updated (full state + version)
    I-->>B: conversation.updated (Messages tab updates)

    B->>R: read.mark {readSeq}
    R->>R: clamp to newest seq, raise Bob's read position, bump version
    R-->>A: read.updated
    R-->>B: read.updated
    R->>D: write snapshot
    R->>I: conversation.read to both users
```

### Read semantics

- A read position is a single number per person: "I have read everything up to `seq` N". It only ever goes up.
- **Unread count** = messages from the other person with `seq` greater than your read position.
- **Double check** on your message = its `seq` is at or below the other person's read position.
- **Sending a message** also raises your own read position to that message, because replying implies you have read what came before.
- The client only sends `read.mark` while the chat screen is focused **and** the app is in the foreground (tab visible on web), so backgrounded devices do not produce false receipts.

## Consistency model

Three things can go out of order or fail: D1 writes, inbox events, and the client's own copy. Each has a rule.

1. **Every change gets a version.** Inside the same transaction as a send or a read change, the room increments `sync_state.version` and computes a full snapshot: newest message, both read positions, both unread counts.
2. **D1 writes are last-writer-wins by version.** The update is guarded with `WHERE sync_version < ?`, so a slow older write can never overwrite a newer one.
3. **Failed D1 writes are repaired.** After a successful write the room records `synced_version`. If `version > synced_version`, the next room access (opening a socket, fetching history, a no-op mark-read) re-writes the current snapshot.
4. **Inbox events carry the full state.** `conversation.updated` and `conversation.read` both include the last message, unread count, both read positions and `version`.
5. **Clients ignore stale events.** A conversation applies an event only if `event.version > conversation.syncVersion`. Refetching the list never replaces a locally newer conversation with an older D1 copy.
6. **Message history is gap-free.** Messages merge by server id and by `(senderId, clientId)`, so optimistic bubbles become server messages without duplicates. After a reconnect the client pages forward from its newest `seq` (up to 5 pages of 100). If the gap is bigger than that, it drops cached history and reloads the newest page, so the thread never has a hole in the middle.

## Authentication and security

### Normal REST calls
Bearer token (native and web, the client always sends `X-Auth-Mode: bearer`) or the session cookie. Mutating routes use `requireAuth` plus `requireCsrfForCookieAuth`.

### WebSockets use single-use tickets
Browsers cannot attach an `Authorization` header to a WebSocket, and putting the 30-day session token in a URL would leak it into logs. Instead:

1. The client calls `POST /api/v1/chats/ws-ticket` with normal auth and a scope: `inbox`, or `room` plus a conversation id (membership is checked).
2. The `UserInbox` DO returns `"<userId>.<secret>"`. Only the secret's SHA-256 is stored; it is valid for **30 seconds**, usable **once**, and bound to its scope.
3. The client opens the socket with `?ticket=...`. The Worker consumes the ticket, checks membership in D1 for room sockets, and only then forwards the upgrade.

The socket routes run **before** authentication, so they are hardened:

- The user id in the ticket must be UUID-shaped **and** exist in `users` (one D1 read) before any Durable Object is addressed. Without this, an anonymous caller could instantiate unlimited `UserInbox` objects and exhaust the Durable Object request quota.
- **Origin check.** Accepted: no `Origin`, one of `ALLOWED_ORIGINS`, or the Worker's own origin. React Native on iOS and Android sets `Origin` to the socket URL's own origin (`https://<worker host>`) on every handshake, so rejecting it would block every native connection. A malicious website cannot forge the Worker's own origin, so cross-site WebSocket hijacking is still blocked.
- Response-mutating middleware (security headers, CORS, no-store) skips `101` responses, which otherwise drop the socket.

### Privacy
- Search returns only `{ id, username, avatarUrl }`, never email, and excludes the caller.
- Non-participants get `404` (not `403`) for any conversation, so ids cannot be probed.
- Exact-email search does reveal whether an address is registered. It is rate limited (60 per minute per user) and only runs for well-formed full emails.

## API reference

All routes are under `/api/v1`. All responses are `no-store`.

### Users
| Method | Path | Notes |
| :--- | :--- | :--- |
| GET | `/users/search?q=` | Plain text or `@handle`: username prefix scan (2 to 20 chars, `[a-z0-9_]`, max 20 results, index-backed range query, so `_` is not a wildcard). `@` after the first character: exact normalized email lookup. 60 requests/min per user; empty or malformed queries return `{ users: [] }` without using quota. |

### Chats
| Method | Path | Notes |
| :--- | :--- | :--- |
| GET | `/chats` | The caller's conversations, newest first, max 100, joined with peer username and avatar. |
| POST | `/chats/direct` | `{ peerUserId }`. `201` if created, `200` if it already existed. `400` for yourself, `404` for an unknown user. 30/min per user. |
| GET | `/chats/:id` | One conversation summary. |
| GET | `/chats/:id/messages` | `beforeSeq` (older page), `afterSeq` (reconnect catch-up, ascending cursor), `limit` (1 to 100, default 50). Not both cursors. Response: `{ messages, hasMore, myReadSeq, peerReadSeq }`, messages newest first. |
| POST | `/chats/:id/messages` | REST fallback: `{ text, clientId? }`. `201` new, `200` duplicate `clientId`. |
| POST | `/chats/:id/read` | REST fallback: `{ readSeq }` returns `{ readSeq, unreadCount }`. |
| POST | `/chats/ws-ticket` | `{ scope: "inbox" }` or `{ scope: "room", conversationId }`. |
| GET | `/chats/ws?ticket=` | Upgrade to the user's inbox socket. |
| GET | `/chats/:id/ws?ticket=` | Upgrade to a room socket. |

### Conversation summary shape
```json
{
  "id": "…",
  "peer": { "id": "…", "username": "bob", "avatarUrl": null },
  "lastMessage": { "id": "…", "seq": 12, "text": "Hey!", "senderId": "…", "createdAt": "…" },
  "unreadCount": 1,
  "myReadSeq": 11,
  "peerReadSeq": 12,
  "syncVersion": 7,
  "createdAt": "…",
  "updatedAt": "…"
}
```

## WebSocket protocol

Frames are JSON text, except the literal strings `"ping"` and `"pong"`.

### Room socket (`/chats/:id/ws`)

Client to server:

| Event | Payload | Result |
| :--- | :--- | :--- |
| `message.send` | `{ type, text, clientId }` | Broadcasts `message.created`. A repeated `clientId` echoes the stored message to the sender only. |
| `read.mark` | `{ type, readSeq }` | Broadcasts `read.updated` if the position moved. |

Server to client:

| Event | Payload |
| :--- | :--- |
| `room.ready` | `{ myReadSeq, peerReadSeq, lastSeq }`, sent right after connect |
| `message.created` | `{ message: { id, seq, clientId, senderId, text, createdAt } }` |
| `read.updated` | `{ userId, readSeq, readAt }` |
| `error` | `{ code, message, clientId? }` with codes `invalid_json`, `invalid_payload`, `payload_too_large`, `invalid_message`, `forbidden`, `rate_limited`, `invalid_read`, `unknown_event` |

### Inbox socket (`/chats/ws`)

Server push only.

| Event | Payload |
| :--- | :--- |
| `inbox.ready` | none |
| `conversation.updated` | `{ conversationId, lastMessage, unreadCount, myReadSeq, peerReadSeq, version, updatedAt }` |
| `conversation.read` | the same state fields plus `{ userId, readSeq }` (who read, and up to where) |
| `conversation.deleted` | `{ conversationId }` |

## Limits

| What | Limit |
| :--- | :--- |
| Message length | 4,000 characters |
| Request/socket frame size | 16 KB |
| `clientId` length | 100 characters |
| Send rate | 30 messages per 10 s per user per conversation (in the room, covers REST and WebSocket) |
| User search | 60 per minute per user, 2 to 20 character prefix, 20 results |
| Open a chat | 30 per minute per user |
| History page | default 50, max 100 |
| Conversation list | newest 100 |
| WebSocket ticket | 30 s, single use |
| Preview text | 200 characters |

## Client

Files in `siso-client/src`:

| File | Role |
| :--- | :--- |
| `lib/chat-api.ts` | Typed REST helpers, ticket requests, WebSocket URL builder, client id generation |
| `lib/chat-socket.ts` | `ReconnectingChatSocket`, shared by the inbox and room sockets |
| `store/chat-store.ts` | Zustand store: conversations, per-conversation threads, optimistic sends, version-guarded inbox events. Reset on sign-out. |
| `hooks/use-chat-inbox.ts` | Mounted once in the root layout while signed in; keeps the inbox socket and list live |
| `hooks/use-screen-active.ts` | True only when the screen is focused and the app is in the foreground |
| `app/(tabs)/index.tsx` | Messages tab: list, unread badges, ticks in previews, local filter, inline people search |
| `app/new-chat.tsx` | New chat: debounced people search, tap to open |
| `app/chat/[id].tsx` | The conversation, built on `@kesha-antonov/react-native-chat` |

### `ReconnectingChatSocket`
- Requests a **fresh ticket before every connect**, since tickets are single use.
- Sends `"ping"` every 25 s and drops the socket if nothing arrives within 10 s.
- **Connect timeout** of 12 s, so a stalled handshake cannot leave the UI on "Connecting…".
- **Foreground and network probes.** On return to the foreground (native) or a visible tab / `online` event (web), an open socket is pinged and dropped if it does not answer within 4 s; a closed one reconnects immediately.
- Exponential backoff with jitter, 1 s up to 15 s, reset on a successful open. A 401, 403 or 404 while fetching a ticket stops reconnecting permanently.

### Sending
1. The message appears immediately as `pending` with a generated `clientId`.
2. It is sent over the room socket; if the socket is not open it goes through `POST /chats/:id/messages` instead.
3. The server's `message.created` (matched by `clientId`) turns it into `sent`.
4. After a socket send, if there is no acknowledgement within 15 s it becomes `failed`. Tapping retry flips it back to `pending` and sends again with the **same** `clientId`.
5. When the socket reconnects, any message still `pending` is re-sent with its `clientId`. The server de-duplicates, so retries can never create a second message.

### Opening a chat
The conversation metadata and the newest page load, and the socket connects. The "Unread messages" divider is placed once the fresh page has loaded, so it reflects what is actually unread. Read marking starts only after that, and only while the screen is active.

## Account deletion

`DELETE /api/v1/auth/me` deletes the user's `conversations` rows, purges each `ChatRoom` DO (closing its sockets and deleting its storage), sends `conversation.deleted` to each peer's inbox, and purges the deleted user's own `UserInbox`. The peer's open chat shows a "Conversation unavailable" state.

## Running, testing and deploying

### Local
```bash
bun --cwd siso-backend db:migrate:local   # first time, and after pulling new migrations
bun backend                               # local Worker
bun client:web                            # or: bun client
```
To try it end to end, use two browser sessions (a normal window and a private one) signed into two accounts.

### Tests and checks
```bash
bun backend:test   # runs inside workerd with real D1, Durable Objects and WebSockets
bun typecheck
bun lint
```
`siso-backend/test/chats.test.ts` covers: username and email search (including `_` safety and no email leakage), the search rate limit, canonical conversation creation and participant isolation, ticket rules (single use, scope, Origin including the Worker's own origin, malformed ids), live messaging and read receipts over real sockets, `ping`/`pong`, `clientId` idempotency, durability across Durable Object eviction, `beforeSeq`/`afterSeq` paging, versioned D1 sync with stale-write rejection and self-repair, structured socket errors, and account-deletion cleanup. The client has no test runner, so client behavior is verified by hand.

### Deploying (order matters)
1. Migrations first: `bun --cwd siso-backend db:migrate:remote`
2. Backend Worker and Durable Objects: `bun backend:deploy`
3. Web: `vercel --prod` from the repo root
4. Mobile: publish an OTA update (`docs/ota-updates.md`). No native modules were added for chat.

Backend changes that the client depends on (such as the Origin rule) take effect as soon as step 2 finishes; client-side fixes reach users only after steps 3 and 4.

## Troubleshooting

| Symptom | Likely cause |
| :--- | :--- |
| Native app stuck on "Connecting…" or "Reconnecting…", web works | The backend is rejecting the handshake. React Native sends the Worker's own origin as `Origin`; the backend must accept it. Confirm with a handshake that includes `Sec-WebSocket-Key` and `Origin` set to the Worker host: a fake ticket should return `401`, not `403`. |
| Messages only update after leaving and re-entering the chat | The room socket is not connected (see above). History still loads over REST, which is why the screen looks fine. |
| WebSocket returns `401` | Ticket already used, expired (30 s), wrong scope, or the user id does not exist. The client fetches a new ticket on every attempt, so a persistent `401` usually means the session token is invalid. |
| WebSocket returns `403` | `Origin` is neither an allowed origin nor the Worker's own origin. |
| Unread badge or preview wrong on the Messages tab | D1 is behind the room. It repairs itself on the next room access; opening the chat forces it. |
| Custom curl handshake returns `400` | Missing `Sec-WebSocket-Key` / `Sec-WebSocket-Version` headers. Add them. |

## Known limitations

- Text only: no attachments, typing indicators or message edit. Reactions and deleting are in `docs/chats.md`.
- No push notifications; unread state is live only while the app is open.
- No block or report.
- The Messages tab shows the newest 100 conversations.
- Exact-email search reveals whether an address is registered (rate limited).
- The send burst limiter lives in the room's memory and resets if the Durable Object is evicted.
- The WebSocket ticket travels in the URL query string. It is single use and expires after 30 seconds, but it can still appear in access logs during that window.
- The client has no automated tests.
