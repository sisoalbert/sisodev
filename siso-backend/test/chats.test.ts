import {
  SELF,
  evictDurableObject,
  listDurableObjectIds,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { ChatRoom } from "../src/durable-objects/chat-room.ts";
import {
  type ChatMessage,
  type ConversationSummary,
  type PeerUser,
  syncConversationSnapshot,
} from "../src/lib/chats.ts";

const AUTH = "http://localhost/api/v1/auth";
const USERS = "http://localhost/api/v1/users";
const CHATS = "http://localhost/api/v1/chats";
const PASSWORD = "StrongPassword123!";

let ipCounter = 0;

type RegisteredAccount = {
  id: string;
  email: string;
  username: string;
  token: string;
};

async function register(email: string, username?: string): Promise<RegisteredAccount> {
  ipCounter += 1;
  const res = await SELF.fetch(`${AUTH}/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "CF-Connecting-IP": `198.51.100.${(ipCounter % 240) + 1}`,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    sessionToken: string;
    user: { id: string; email: string; username: string };
  };

  let resolvedUsername = body.user.username;
  if (username && username !== resolvedUsername) {
    const patch = await SELF.fetch(`${AUTH}/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${body.sessionToken}`,
      },
      body: JSON.stringify({ username }),
    });
    expect(patch.status).toBe(200);
    resolvedUsername = ((await patch.json()) as { user: { username: string } }).user.username;
  }

  return {
    id: body.user.id,
    email: body.user.email,
    username: resolvedUsername,
    token: body.sessionToken,
  };
}

function api(
  url: string,
  token: string | null,
  method = "GET",
  body?: unknown
): Promise<Response> {
  return SELF.fetch(url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

class TestSocketQueue {
  private readonly queue: string[] = [];
  private readonly waiters: ((data: string) => void)[] = [];

  constructor(readonly ws: WebSocket) {
    ws.accept();
    ws.addEventListener("message", (event) => {
      const data = typeof event.data === "string" ? event.data : "";
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter(data);
      } else {
        this.queue.push(data);
      }
    });
  }

  nextRaw(timeoutMs = 2000): Promise<string> {
    const queued = this.queue.shift();
    if (queued !== undefined) {
      return Promise.resolve(queued);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(onData);
        if (index !== -1) {
          this.waiters.splice(index, 1);
        }
        reject(new Error(`Timed out waiting for WebSocket message after ${timeoutMs}ms`));
      }, timeoutMs);
      const onData = (data: string) => {
        clearTimeout(timer);
        resolve(data);
      };
      this.waiters.push(onData);
    });
  }

  async nextJson<T = Record<string, unknown>>(timeoutMs = 2000): Promise<T> {
    const raw = await this.nextRaw(timeoutMs);
    return JSON.parse(raw) as T;
  }

  close(): void {
    try {
      this.ws.close(1000, "test done");
    } catch {
      // Ignore already-closed sockets
    }
  }
}

async function mintTicket(
  token: string,
  payload: { scope: "inbox" } | { scope: "room"; conversationId: string }
): Promise<string> {
  const res = await api(`${CHATS}/ws-ticket`, token, "POST", payload);
  expect(res.status).toBe(200);
  return ((await res.json()) as { ticket: string }).ticket;
}

async function connectSocket(url: string, origin?: string): Promise<TestSocketQueue> {
  const res = await SELF.fetch(url, {
    headers: {
      Upgrade: "websocket",
      ...(origin ? { Origin: origin } : {}),
    },
  });
  expect(res.status).toBe(101);
  expect(res.webSocket).toBeTruthy();
  return new TestSocketQueue(res.webSocket!);
}

describe("1:1 realtime chats", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM conversations"),
      env.DB.prepare("DELETE FROM notes"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  describe("user search", () => {
    it("supports username prefix search and exact email match without leaking emails", async () => {
      const alice = await register("alice.one@example.com", "alice_dev");
      const alison = await register("alison.two@example.com", "alison");
      const bob = await register("bob.smith@example.com", "bob_builder");

      // Auth required
      expect((await api(`${USERS}/search?q=ali`, null)).status).toBe(401);

      // Prefix search (plain and @-prefixed) excludes self and never returns email
      const byPrefix = await api(`${USERS}/search?q=ali`, alice.token);
      expect(byPrefix.status).toBe(200);
      const prefixData = (await byPrefix.json()) as { users: PeerUser[] };
      expect(prefixData.users).toHaveLength(1);
      expect(prefixData.users[0]).toMatchObject({ id: alison.id, username: "alison" });
      expect(prefixData.users[0]).not.toHaveProperty("email");

      const byAtPrefix = await api(`${USERS}/search?q=@al`, bob.token);
      const atData = (await byAtPrefix.json()) as { users: PeerUser[] };
      expect(atData.users.map((u) => u.username)).toEqual(["alice_dev", "alison"]);

      // Underscore in prefix must NOT behave like a SQL LIKE single-char wildcard
      const underscoreRes = await api(`${USERS}/search?q=alice_`, bob.token);
      const underscoreData = (await underscoreRes.json()) as { users: PeerUser[] };
      expect(underscoreData.users.map((u) => u.username)).toEqual(["alice_dev"]);

      // Exact email match finds Bob (case-insensitive) without returning his email
      const byEmail = await api(
        `${USERS}/search?q=${encodeURIComponent("BOB.SMITH@EXAMPLE.COM")}`,
        alice.token
      );
      const emailData = (await byEmail.json()) as { users: PeerUser[] };
      expect(emailData.users).toHaveLength(1);
      expect(emailData.users[0]).toMatchObject({ id: bob.id, username: "bob_builder" });
      expect(emailData.users[0]).not.toHaveProperty("email");

      // Partial email returns nothing (no substring email scraping)
      const partialEmail = await api(
        `${USERS}/search?q=${encodeURIComponent("bob.smith@exam")}`,
        alice.token
      );
      expect(((await partialEmail.json()) as { users: PeerUser[] }).users).toEqual([]);

      // Searching own email returns nothing
      const selfEmail = await api(
        `${USERS}/search?q=${encodeURIComponent(alice.email)}`,
        alice.token
      );
      expect(((await selfEmail.json()) as { users: PeerUser[] }).users).toEqual([]);
    });
  });

  describe("direct conversations and isolation", () => {
    it("creates one canonical conversation per user pair and isolates non-participants", async () => {
      const alice = await register("chat-alice@example.com", "chat_alice");
      const bob = await register("chat-bob@example.com", "chat_bob");
      const charlie = await register("chat-charlie@example.com", "chat_charlie");

      // Cannot chat with yourself or missing user
      expect((await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: alice.id })).status).toBe(400);
      expect(
        (await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: "missing-id" })).status
      ).toBe(404);

      // Alice opens direct chat with Bob -> 201
      const first = await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: bob.id });
      expect(first.status).toBe(201);
      const { conversation: conv1 } = (await first.json()) as {
        conversation: ConversationSummary;
      };
      expect(conv1.peer).toMatchObject({ id: bob.id, username: "chat_bob" });
      expect(conv1.peer).not.toHaveProperty("email");

      // Bob opening direct chat with Alice returns the exact same conversation -> 200
      const second = await api(`${CHATS}/direct`, bob.token, "POST", { peerUserId: alice.id });
      expect(second.status).toBe(200);
      const { conversation: conv2 } = (await second.json()) as {
        conversation: ConversationSummary;
      };
      expect(conv2.id).toBe(conv1.id);
      expect(conv2.peer).toMatchObject({ id: alice.id, username: "chat_alice" });

      // Charlie cannot inspect, message, read, or request a WS ticket for Alice/Bob's chat
      expect((await api(`${CHATS}/${conv1.id}`, charlie.token)).status).toBe(404);
      expect((await api(`${CHATS}/${conv1.id}/messages`, charlie.token)).status).toBe(404);
      expect(
        (await api(`${CHATS}/${conv1.id}/messages`, charlie.token, "POST", { text: "hi" })).status
      ).toBe(404);
      expect(
        (await api(`${CHATS}/${conv1.id}/read`, charlie.token, "POST", { readSeq: 1 })).status
      ).toBe(404);
      expect(
        (
          await api(`${CHATS}/ws-ticket`, charlie.token, "POST", {
            scope: "room",
            conversationId: conv1.id,
          })
        ).status
      ).toBe(404);
    });
  });

  describe("realtime WebSockets, read receipts, and Durable Object persistence", () => {
    it("enforces single-use scoped tickets, Origin checks, ping/pong, live messaging, and read receipts", async () => {
      const alice = await register("ws-alice@example.com", "ws_alice");
      const bob = await register("ws-bob@example.com", "ws_bob");

      const openRes = await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: bob.id });
      const { conversation } = (await openRes.json()) as { conversation: ConversationSummary };

      // Forbidden Origin is rejected before upgrade
      const blockedTicket = await mintTicket(alice.token, { scope: "inbox" });
      const blockedRes = await SELF.fetch(`${CHATS}/ws?ticket=${encodeURIComponent(blockedTicket)}`, {
        headers: { Upgrade: "websocket", Origin: "https://evil.example" },
      });
      expect(blockedRes.status).toBe(403);

      // React Native sends the Worker's own origin as Origin on every native handshake.
      const nativeTicket = await mintTicket(alice.token, { scope: "inbox" });
      const nativeSocket = await connectSocket(
        `${CHATS}/ws?ticket=${encodeURIComponent(nativeTicket)}`,
        "http://localhost"
      );
      expect(await nativeSocket.nextJson()).toEqual({ type: "inbox.ready" });
      nativeSocket.close();

      // Wrong scope is rejected (inbox ticket cannot open room)
      const wrongScopeRes = await SELF.fetch(
        `${CHATS}/${conversation.id}/ws?ticket=${encodeURIComponent(blockedTicket)}`,
        { headers: { Upgrade: "websocket" } }
      );
      expect(wrongScopeRes.status).toBe(401);

      // Connect Bob's inbox WebSocket (with allowed browser Origin)
      const bobInboxTicket = await mintTicket(bob.token, { scope: "inbox" });
      const bobInbox = await connectSocket(
        `${CHATS}/ws?ticket=${encodeURIComponent(bobInboxTicket)}`,
        "http://localhost:8081"
      );
      expect(await bobInbox.nextJson()).toEqual({ type: "inbox.ready" });

      // Ticket is single-use: replaying it returns 401
      const replayRes = await SELF.fetch(
        `${CHATS}/ws?ticket=${encodeURIComponent(bobInboxTicket)}`,
        { headers: { Upgrade: "websocket" } }
      );
      expect(replayRes.status).toBe(401);

      // Edge auto-response handles ping -> pong without waking DO logic
      bobInbox.ws.send("ping");
      expect(await bobInbox.nextRaw()).toBe("pong");

      // Connect both Alice and Bob to the ChatRoom WebSocket
      const aliceRoomTicket = await mintTicket(alice.token, {
        scope: "room",
        conversationId: conversation.id,
      });
      const bobRoomTicket = await mintTicket(bob.token, {
        scope: "room",
        conversationId: conversation.id,
      });

      const aliceRoom = await connectSocket(
        `${CHATS}/${conversation.id}/ws?ticket=${encodeURIComponent(aliceRoomTicket)}`
      );
      const bobRoom = await connectSocket(
        `${CHATS}/${conversation.id}/ws?ticket=${encodeURIComponent(bobRoomTicket)}`
      );

      expect(await aliceRoom.nextJson()).toEqual({
        type: "room.ready",
        myReadSeq: 0,
        peerReadSeq: 0,
        lastSeq: 0,
        deletedMessageIds: [],
        reactionUpdates: [],
        voiceUpdates: [],
      });
      expect(await bobRoom.nextJson()).toEqual({
        type: "room.ready",
        myReadSeq: 0,
        peerReadSeq: 0,
        lastSeq: 0,
        deletedMessageIds: [],
        reactionUpdates: [],
        voiceUpdates: [],
      });

      // Alice sends a message over WebSocket with clientId
      aliceRoom.ws.send(
        JSON.stringify({ type: "message.send", text: "Hello Bob!", clientId: "client-msg-1" })
      );

      const aliceEvent = await aliceRoom.nextJson<{ type: string; message: ChatMessage }>();
      const bobEvent = await bobRoom.nextJson<{ type: string; message: ChatMessage }>();
      expect(aliceEvent.type).toBe("message.created");
      expect(aliceEvent.message).toMatchObject({
        seq: 1,
        clientId: "client-msg-1",
        senderId: alice.id,
        text: "Hello Bob!",
      });
      expect(bobEvent.message.id).toBe(aliceEvent.message.id);

      // Bob's UserInbox receives the live conversation summary update with unreadCount = 1
      const inboxUpdated = await bobInbox.nextJson<{
        type: string;
        conversationId: string;
        unreadCount: number;
        lastMessage: { text: string; seq: number };
      }>();
      expect(inboxUpdated).toMatchObject({
        type: "conversation.updated",
        conversationId: conversation.id,
        unreadCount: 1,
        lastMessage: { text: "Hello Bob!", seq: 1 },
        version: 1,
      });

      // Idempotent retry with same clientId echoes existing message without creating seq 2
      aliceRoom.ws.send(
        JSON.stringify({ type: "message.send", text: "Hello Bob!", clientId: "client-msg-1" })
      );
      const retryEcho = await aliceRoom.nextJson<{ type: string; message: ChatMessage }>();
      expect(retryEcho.message.id).toBe(aliceEvent.message.id);
      expect(retryEcho.message.seq).toBe(1);

      // Bob marks message seq 1 as read -> Alice sees read receipt & Bob's unread clears
      bobRoom.ws.send(JSON.stringify({ type: "read.mark", readSeq: 1 }));
      const aliceRead = await aliceRoom.nextJson<{
        type: string;
        userId: string;
        readSeq: number;
      }>();
      const bobRead = await bobRoom.nextJson<{
        type: string;
        userId: string;
        readSeq: number;
      }>();
      expect(aliceRead).toMatchObject({ type: "read.updated", userId: bob.id, readSeq: 1 });
      expect(bobRead).toMatchObject({ type: "read.updated", userId: bob.id, readSeq: 1 });

      const inboxRead = await bobInbox.nextJson<{
        type: string;
        conversationId: string;
        userId: string;
        readSeq: number;
        unreadCount: number;
      }>();
      expect(inboxRead).toMatchObject({
        type: "conversation.read",
        conversationId: conversation.id,
        userId: bob.id,
        readSeq: 1,
        unreadCount: 0,
        myReadSeq: 1,
        peerReadSeq: 1,
        lastMessage: { text: "Hello Bob!", seq: 1 },
        version: 2,
      });

      // Verify D1 conversation summary reflects read receipt and cleared unread count
      const aliceList = (await (await api(CHATS, alice.token)).json()) as {
        conversations: ConversationSummary[];
      };
      expect(aliceList.conversations[0]).toMatchObject({
        id: conversation.id,
        unreadCount: 0,
        myReadSeq: 1,
        peerReadSeq: 1,
      });

      aliceRoom.close();
      bobRoom.close();
      bobInbox.close();
    });

    it("persists messages in DO SQLite across eviction and supports beforeSeq/afterSeq pagination", async () => {
      const alice = await register("page-alice@example.com", "page_alice");
      const bob = await register("page-bob@example.com", "page_bob");
      const { conversation } = (
        await (await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: bob.id })).json()
      ) as { conversation: ConversationSummary };

      for (let i = 1; i <= 5; i += 1) {
        const res = await api(`${CHATS}/${conversation.id}/messages`, alice.token, "POST", {
          text: `msg-${i}`,
          clientId: `cid-${i}`,
        });
        expect(res.status).toBe(201);
      }

      // Duplicate REST send with existing clientId returns 200 and same message
      const dupRes = await api(`${CHATS}/${conversation.id}/messages`, alice.token, "POST", {
        text: "msg-1",
        clientId: "cid-1",
      });
      expect(dupRes.status).toBe(200);
      const dupBody = (await dupRes.json()) as { message: ChatMessage };
      expect(dupBody.message.seq).toBe(1);

      // Evict the ChatRoom Durable Object from memory to verify SQLite durability
      const stub = env.CHAT_ROOMS.getByName(conversation.id);
      await evictDurableObject(stub);

      await runInDurableObject(stub, async (_instance: ChatRoom, state) => {
        const count = state.storage.sql
          .exec<{ count: number }>("SELECT COUNT(*) AS count FROM messages")
          .one().count;
        expect(count).toBe(5);
      });

      // Initial page (limit 2) returns newest first: [5, 4]
      const page1 = (
        await (await api(`${CHATS}/${conversation.id}/messages?limit=2`, bob.token)).json()
      ) as { messages: ChatMessage[]; hasMore: boolean };
      expect(page1.messages.map((m) => m.seq)).toEqual([5, 4]);
      expect(page1.hasMore).toBe(true);

      // beforeSeq=4 returns [3, 2]
      const page2 = (
        await (
          await api(`${CHATS}/${conversation.id}/messages?beforeSeq=4&limit=2`, bob.token)
        ).json()
      ) as { messages: ChatMessage[]; hasMore: boolean };
      expect(page2.messages.map((m) => m.seq)).toEqual([3, 2]);
      expect(page2.hasMore).toBe(true);

      // afterSeq=2 returns missed messages [5, 4, 3]
      const catchUp = (
        await (await api(`${CHATS}/${conversation.id}/messages?afterSeq=2`, bob.token)).json()
      ) as { messages: ChatMessage[]; hasMore: boolean };
      expect(catchUp.messages.map((m) => m.seq)).toEqual([5, 4, 3]);
      expect(catchUp.hasMore).toBe(false);
    });

    it("purges ChatRoom DO storage and notifies peer inbox when an account is deleted", async () => {
      const alice = await register("del-alice@example.com", "del_alice");
      const bob = await register("del-bob@example.com", "del_bob");
      const { conversation } = (
        await (await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: bob.id })).json()
      ) as { conversation: ConversationSummary };

      await api(`${CHATS}/${conversation.id}/messages`, alice.token, "POST", {
        text: "Goodbye soon",
      });

      const bobInboxTicket = await mintTicket(bob.token, { scope: "inbox" });
      const bobInbox = await connectSocket(
        `${CHATS}/ws?ticket=${encodeURIComponent(bobInboxTicket)}`
      );
      expect(await bobInbox.nextJson()).toEqual({ type: "inbox.ready" });

      const delRes = await SELF.fetch(`${AUTH}/me`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${alice.token}`,
        },
        body: JSON.stringify({ password: PASSWORD }),
      });
      expect(delRes.status).toBe(204);

      // Peer receives live conversation.deleted event
      const deletedEvent = await bobInbox.nextJson<{ type: string; conversationId: string }>();
      expect(deletedEvent).toEqual({
        type: "conversation.deleted",
        conversationId: conversation.id,
      });

      // Bob's conversation list is now empty
      const bobList = (await (await api(CHATS, bob.token)).json()) as {
        conversations: ConversationSummary[];
      };
      expect(bobList.conversations).toHaveLength(0);

      // ChatRoom DO storage was completely purged
      const stub = env.CHAT_ROOMS.getByName(conversation.id);
      await runInDurableObject(stub, async (_instance: ChatRoom, state) => {
        const tables = state.storage.sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
          .toArray();
        if (tables.length > 0) {
          const count = state.storage.sql
            .exec<{ count: number }>("SELECT COUNT(*) AS count FROM messages")
            .one().count;
          expect(count).toBe(0);
        }
      });

      bobInbox.close();
    });

    it("returns structured WebSocket errors for invalid messages and preserves clientId", async () => {
      const alice = await register("err-alice@example.com", "err_alice");
      const bob = await register("err-bob@example.com", "err_bob");
      const { conversation } = (
        await (await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: bob.id })).json()
      ) as { conversation: ConversationSummary };

      const ticket = await mintTicket(alice.token, {
        scope: "room",
        conversationId: conversation.id,
      });
      const room = await connectSocket(
        `${CHATS}/${conversation.id}/ws?ticket=${encodeURIComponent(ticket)}`
      );
      expect(await room.nextJson()).toMatchObject({ type: "room.ready" });

      room.ws.send(JSON.stringify({ type: "message.send", text: "   ", clientId: "bad-1" }));
      const errEvent = await room.nextJson<{
        type: string;
        code: string;
        clientId?: string;
      }>();
      expect(errEvent).toMatchObject({
        type: "error",
        code: "invalid_message",
        clientId: "bad-1",
      });

      room.close();
    });

    it("rejects malformed or unknown-user ticket ids before reaching any Durable Object", async () => {
      const beforeIds = (await listDurableObjectIds(env.USER_INBOXES)).map((id) => id.toString());
      const tickets = [
        "nodot",
        ".secret",
        "not-a-uuid.secret",
        `${crypto.randomUUID()}.secret`,
      ];
      for (const ticket of tickets) {
        const inbox = await SELF.fetch(`${CHATS}/ws?ticket=${encodeURIComponent(ticket)}`, {
          headers: { Upgrade: "websocket", "CF-Connecting-IP": "198.51.100.201" },
        });
        expect(inbox.status).toBe(401);
        const room = await SELF.fetch(
          `${CHATS}/${crypto.randomUUID()}/ws?ticket=${encodeURIComponent(ticket)}`,
          { headers: { Upgrade: "websocket", "CF-Connecting-IP": "198.51.100.202" } }
        );
        expect(room.status).toBe(401);
      }

      const afterIds = (await listDurableObjectIds(env.USER_INBOXES)).map((id) => id.toString());
      expect(afterIds).toEqual(beforeIds);
    });

    it("rate-limits repeated failed WebSocket upgrades by IP even for known user ids", async () => {
      const alice = await register("ws-rl-alice@example.com", "ws_rl_alice");
      const attackerIp = "203.0.113.77";

      for (let i = 0; i < 30; i += 1) {
        const res = await SELF.fetch(
          `${CHATS}/ws?ticket=${encodeURIComponent(`${alice.id}.wrong-${i}`)}`,
          { headers: { Upgrade: "websocket", "CF-Connecting-IP": attackerIp } }
        );
        expect(res.status).toBe(401);
      }

      const blocked = await SELF.fetch(
        `${CHATS}/ws?ticket=${encodeURIComponent(`${alice.id}.wrong-31`)}`,
        { headers: { Upgrade: "websocket", "CF-Connecting-IP": attackerIp } }
      );
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get("Retry-After")).toBeTruthy();
    });

    it("syncs D1 with a monotonic version, ignores stale writes, and heals failed syncs", async () => {
      const alice = await register("sync-alice@example.com", "sync_alice");
      const bob = await register("sync-bob@example.com", "sync_bob");
      const { conversation } = (
        await (await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: bob.id })).json()
      ) as { conversation: ConversationSummary };

      for (const text of ["one", "two"]) {
        await api(`${CHATS}/${conversation.id}/messages`, alice.token, "POST", { text });
      }
      await api(`${CHATS}/${conversation.id}/read`, bob.token, "POST", { readSeq: 2 });

      const summaryFor = async (token: string) =>
        (
          (await (await api(`${CHATS}/${conversation.id}`, token)).json()) as {
            conversation: ConversationSummary;
          }
        ).conversation;

      // Two sends + one read = version 3 for both participants.
      expect(await summaryFor(bob.token)).toMatchObject({
        syncVersion: 3,
        unreadCount: 0,
        myReadSeq: 2,
        lastMessage: { seq: 2, text: "two" },
      });
      expect(await summaryFor(alice.token)).toMatchObject({ syncVersion: 3, peerReadSeq: 2 });

      // An older snapshot (e.g. a slow, reordered D1 write) must not overwrite newer state.
      const applied = await syncConversationSnapshot(env.DB, conversation.id, {
        version: 1,
        lastMessage: null,
        userAReadSeq: 0,
        userBReadSeq: 0,
        userAUnreadCount: 99,
        userBUnreadCount: 99,
      });
      expect(applied).toBe(false);
      expect((await summaryFor(bob.token)).unreadCount).toBe(0);

      // Simulate a swallowed D1 failure: stale D1 row and a dirty room.
      await env.DB.prepare(
        `UPDATE conversations
         SET sync_version = 0, user_a_unread_count = 42, user_b_unread_count = 42,
             user_a_read_seq = 0, user_b_read_seq = 0
         WHERE id = ?1`
      )
        .bind(conversation.id)
        .run();
      await runInDurableObject(
        env.CHAT_ROOMS.getByName(conversation.id),
        async (_instance: ChatRoom, state) => {
          state.storage.sql.exec("UPDATE sync_state SET synced_version = 0 WHERE id = 1");
        }
      );

      // Any room access repairs the D1 index from the authoritative room state.
      await api(`${CHATS}/${conversation.id}/messages?limit=1`, bob.token);
      expect(await summaryFor(bob.token)).toMatchObject({
        syncVersion: 3,
        unreadCount: 0,
        myReadSeq: 2,
      });
    });
  });

  describe("deleting messages", () => {
    async function openWithMessages(texts: string[]) {
      const alice = await register("rm-alice@example.com", "rm_alice");
      const bob = await register("rm-bob@example.com", "rm_bob");
      const { conversation } = (
        await (await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: bob.id })).json()
      ) as { conversation: ConversationSummary };
      const messages: ChatMessage[] = [];
      for (const text of texts) {
        const res = await api(`${CHATS}/${conversation.id}/messages`, alice.token, "POST", { text });
        expect(res.status).toBe(201);
        messages.push(((await res.json()) as { message: ChatMessage }).message);
      }
      const url = `${CHATS}/${conversation.id}`;
      const summary = async (token: string) =>
        ((await (await api(url, token)).json()) as { conversation: ConversationSummary }).conversation;
      return { alice, bob, url, conversationId: conversation.id, messages, summary };
    }

    it("deletes a message for both people and moves the preview and unread count back", async () => {
      const { alice, bob, url, conversationId, messages, summary } = await openWithMessages([
        "first",
        "second",
      ]);
      const ticket = await mintTicket(bob.token, { scope: "room", conversationId });
      const room = await connectSocket(`${url}/ws?ticket=${encodeURIComponent(ticket)}`);
      expect(await room.nextJson()).toMatchObject({ type: "room.ready", deletedMessageIds: [] });
      const inboxTicket = await mintTicket(bob.token, { scope: "inbox" });
      const inbox = await connectSocket(`${CHATS}/ws?ticket=${encodeURIComponent(inboxTicket)}`);
      expect(await inbox.nextJson()).toEqual({ type: "inbox.ready" });

      const res = await api(`${url}/messages/${messages[1].id}`, alice.token, "DELETE");
      expect(res.status).toBe(204);

      expect(await room.nextJson()).toEqual({ type: "message.deleted", messageId: messages[1].id });
      expect(await inbox.nextJson()).toMatchObject({
        type: "conversation.updated",
        lastMessage: { id: messages[0].id, text: "first" },
        unreadCount: 1,
      });
      const page = (await (await api(`${url}/messages`, bob.token)).json()) as {
        messages: ChatMessage[];
      };
      expect(page.messages.map((m) => m.text)).toEqual(["first"]);
      expect(await summary(bob.token)).toMatchObject({
        lastMessage: { text: "first" },
        unreadCount: 1,
      });

      // Deleting the only message left clears the preview.
      expect((await api(`${url}/messages/${messages[0].id}`, alice.token, "DELETE")).status).toBe(204);
      expect(await summary(bob.token)).toMatchObject({ lastMessage: null, unreadCount: 0 });

      // A device that was offline learns about both deletions when it reconnects.
      const later = await mintTicket(bob.token, { scope: "room", conversationId });
      const reconnected = await connectSocket(`${url}/ws?ticket=${encodeURIComponent(later)}`);
      expect(await reconnected.nextJson()).toMatchObject({
        type: "room.ready",
        lastSeq: 0,
        deletedMessageIds: [messages[0].id, messages[1].id],
      });

      // New messages still get a fresh, higher seq.
      const next = await api(`${url}/messages`, alice.token, "POST", { text: "third" });
      expect(((await next.json()) as { message: ChatMessage }).message.seq).toBe(3);

      room.close();
      inbox.close();
      reconnected.close();
    });

    it("only lets participants delete their own messages", async () => {
      const { alice, bob, url, messages } = await openWithMessages(["mine"]);
      const eve = await register("rm-eve@example.com", "rm_eve");
      const target = `${url}/messages/${messages[0].id}`;

      expect((await api(target, null, "DELETE")).status).toBe(401);
      expect((await api(target, eve.token, "DELETE")).status).toBe(404);
      expect((await api(target, bob.token, "DELETE")).status).toBe(403);
      expect((await api(target, alice.token, "DELETE")).status).toBe(204);
      expect((await api(target, alice.token, "DELETE")).status).toBe(404);
    });
  });

  describe("reactions", () => {
    async function openWithMessage() {
      const alice = await register("rx-alice@example.com", "rx_alice");
      const bob = await register("rx-bob@example.com", "rx_bob");
      const { conversation } = (
        await (await api(`${CHATS}/direct`, alice.token, "POST", { peerUserId: bob.id })).json()
      ) as { conversation: ConversationSummary };
      const url = `${CHATS}/${conversation.id}`;
      const sent = await api(`${url}/messages`, alice.token, "POST", { text: "hi" });
      const { message } = (await sent.json()) as { message: ChatMessage };
      const react = (token: string | null, emoji: unknown, active: unknown = true) =>
        api(`${url}/messages/${message.id}/reactions`, token, "PUT", { emoji, active });
      const reactions = async () => {
        const page = (await (await api(`${url}/messages`, bob.token)).json()) as {
          messages: ChatMessage[];
        };
        return page.messages[0].reactions;
      };
      const openRoom = async () => {
        const ticket = await mintTicket(alice.token, {
          scope: "room",
          conversationId: conversation.id,
        });
        return connectSocket(`${url}/ws?ticket=${encodeURIComponent(ticket)}`);
      };
      return { alice, bob, url, message, react, reactions, openRoom };
    }

    it("adds and removes reactions live, without touching the preview or unread count", async () => {
      const { alice, bob, url, message, react, reactions, openRoom } = await openWithMessage();
      const room = await openRoom();
      expect(await room.nextJson()).toMatchObject({ type: "room.ready", reactionUpdates: [] });
      const before = await (await api(url, bob.token)).json();

      expect((await react(bob.token, "👍")).status).toBe(200);
      const added = await room.nextJson<{ reactionsRev: number }>();
      expect(added).toMatchObject({
        type: "message.reactions",
        messageId: message.id,
        reactions: [{ emoji: "👍", userIds: [bob.id] }],
      });
      // Saying it twice changes nothing.
      expect(await (await react(bob.token, "👍")).json()).toEqual({
        reactions: [{ emoji: "👍", userIds: [bob.id] }],
        reactionsRev: added.reactionsRev,
      });

      // People can react to their own messages too.
      await react(alice.token, "👍");
      expect(await reactions()).toEqual([{ emoji: "👍", userIds: [bob.id, alice.id] }]);
      expect(await (await api(url, bob.token)).json()).toEqual(before);

      await react(alice.token, "👍", false);
      await react(bob.token, "👍", false);
      expect(await reactions()).toEqual([]);

      // A device that was offline learns that they were removed.
      const later = await openRoom();
      const ready = await later.nextJson<{
        reactionUpdates: { messageId: string; reactions: unknown[]; reactionsRev: number }[];
      }>();
      expect(ready.reactionUpdates).toMatchObject([{ messageId: message.id, reactions: [] }]);
      expect(ready.reactionUpdates[0].reactionsRev).toBeGreaterThan(added.reactionsRev);
      room.close();
      later.close();
    });

    it("keeps three reactions per person, replacing the oldest", async () => {
      const { bob, react, reactions } = await openWithMessage();
      for (const emoji of ["👍", "❤️", "😂", "🎉"]) {
        expect((await react(bob.token, emoji)).status).toBe(200);
      }
      expect((await reactions()).map((item) => item.emoji)).toEqual(["❤️", "😂", "🎉"]);
    });

    it("validates the emoji and who is asking", async () => {
      const { alice, bob, url, message, react } = await openWithMessage();
      const eve = await register("rx-eve@example.com", "rx_eve");
      expect((await react(null, "👍")).status).toBe(401);
      expect((await react(eve.token, "👍")).status).toBe(404);
      for (const emoji of ["", "a", "1", "👍👍", "<b>", 5, undefined]) {
        expect((await react(bob.token, emoji)).status).toBe(400);
      }
      expect((await react(bob.token, "👍", "yes")).status).toBe(400);
      for (const emoji of ["👨‍👩‍👧‍👦", "👍🏽", "🇿🇦", "1️⃣"]) {
        expect((await react(bob.token, emoji)).status).toBe(200);
      }

      // Deleting the message takes its reactions along.
      await api(`${url}/messages/${message.id}`, alice.token, "DELETE");
      expect((await react(bob.token, "👍")).status).toBe(404);
    });
  });

  describe("search rate limiting", () => {
    it("only charges quota for queries that reach the database", async () => {
      const alice = await register("rl-alice@example.com", "rl_alice");

      for (let i = 0; i < 70; i += 1) {
        const res = await api(`${USERS}/search?q=`, alice.token);
        expect(res.status).toBe(200);
      }

      for (let i = 0; i < 60; i += 1) {
        const res = await api(`${USERS}/search?q=zz`, alice.token);
        expect(res.status).toBe(200);
      }
      const limited = await api(`${USERS}/search?q=zz`, alice.token);
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBeTruthy();
    });
  });
});
