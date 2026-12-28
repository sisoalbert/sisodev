import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifyUser } from "../src/lib/notifications.ts";
import { checkPushReceipts } from "../src/lib/push.ts";
import { base64UrlDecode, base64UrlEncode, deriveContentKeys } from "../src/lib/web-push.ts";
import { runDueReminders } from "../src/lib/reminders.ts";

const AUTH = "http://localhost/api/v1/auth";
const NOTIFICATIONS = "http://localhost/api/v1/notifications";
const CHATS = "http://localhost/api/v1/chats";
const REMINDERS = "http://localhost/api/v1/reminders";
const PASSWORD = "StrongPassword123!";
const MINUTE = 60 * 1000;

// ---------------------------------------------------------------------------
// Push service mocks (Expo push API and a browser push service)
// ---------------------------------------------------------------------------

type ExpoSent = {
  to: string;
  title: string;
  body: string;
  data: { notificationId: string; url: string | null };
  badge: number;
  channelId: string;
  threadId: string;
};

const expoSent: ExpoSent[] = [];
const expoAuth: (string | null)[] = [];
const webSent: { endpoint: string; headers: Headers; body: Uint8Array<ArrayBuffer> }[] = [];
/** Expo tokens whose ticket comes back as DeviceNotRegistered. */
const unregisteredTokens = new Set<string>();
const receipts: Record<string, unknown> = {};
const webBehavior = { status: 201 };

let previousFetch: typeof fetch;

beforeEach(() => {
  expoSent.length = 0;
  expoAuth.length = 0;
  webSent.length = 0;
  unregisteredTokens.clear();
  for (const key of Object.keys(receipts)) delete receipts[key];
  webBehavior.status = 201;

  previousFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === "https://exp.host/--/api/v2/push/send") {
      expoAuth.push(new Headers(init?.headers).get("Authorization"));
      const messages = JSON.parse(String(init?.body)) as ExpoSent[];
      expoSent.push(...messages);
      return Response.json({
        data: messages.map((message) =>
          unregisteredTokens.has(message.to)
            ? { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } }
            : { status: "ok", id: crypto.randomUUID() }
        ),
      });
    }
    if (url === "https://exp.host/--/api/v2/push/getReceipts") {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      return Response.json({
        data: Object.fromEntries(ids.filter((id) => receipts[id]).map((id) => [id, receipts[id]])),
      });
    }
    if (url.startsWith("https://fcm.googleapis.com/")) {
      const request = new Request(input, init);
      webSent.push({
        endpoint: url,
        headers: request.headers,
        body: new Uint8Array(await request.arrayBuffer()),
      });
      return new Response(null, { status: webBehavior.status });
    }
    return previousFetch(input, init);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = previousFetch;
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let ipCounter = 0;

type Account = { id: string; token: string };

async function register(email: string, username?: string): Promise<Account> {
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
  const body = (await res.json()) as { sessionToken: string; user: { id: string } };
  await env.DB.prepare("UPDATE users SET email_verified = 1 WHERE id = ?1").bind(body.user.id).run();
  if (username) {
    await env.DB.prepare("UPDATE users SET username = ?2 WHERE id = ?1")
      .bind(body.user.id, username)
      .run();
  }
  return { id: body.user.id, token: body.sessionToken };
}

function api(token: string | null, url: string, method = "GET", body?: unknown) {
  return SELF.fetch(url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

type Notification = {
  id: string;
  type: "chat" | "reminder" | "system";
  title: string;
  body: string;
  url: string | null;
  count: number;
  createdAt: string;
  readAt: string | null;
};

type ListResponse = { notifications: Notification[]; unreadCount: number; nextCursor: string | null };

async function list(token: string, query = ""): Promise<ListResponse> {
  const res = await api(token, `${NOTIFICATIONS}${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ListResponse;
}

function expoToken(name: string): string {
  return `ExponentPushToken[${name.padEnd(22, "x")}]`;
}

async function registerExpo(account: Account, token: string, platform = "ios") {
  const res = await api(account.token, `${NOTIFICATIONS}/devices`, "POST", {
    kind: "expo",
    token,
    platform,
  });
  expect(res.status).toBe(201);
}

/** A real browser-like subscription: an ECDH P-256 key pair and a 16-byte auth secret. */
async function webSubscription(endpoint: string) {
  const keys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer;
  return {
    privateKey: keys.privateKey,
    json: {
      endpoint,
      keys: {
        p256dh: base64UrlEncode(raw),
        auth: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
      },
    },
  };
}

/** Decrypts an aes128gcm Web Push body exactly as the browser does (RFC 8291 / RFC 8188). */
async function decryptWebPush(
  body: Uint8Array<ArrayBuffer>,
  subscription: Awaited<ReturnType<typeof webSubscription>>
): Promise<unknown> {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset).getUint32(16);
  expect(recordSize).toBe(4096);
  const idLength = body[20];
  const asPublic = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);

  const asKey = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: asKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      subscription.privateKey,
      256
    )
  );
  const { cek, nonce } = await deriveContentKeys({
    ecdhSecret,
    authSecret: base64UrlDecode(subscription.json.keys.auth),
    uaPublic: base64UrlDecode(subscription.json.keys.p256dh),
    asPublic,
    salt,
  });
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, ciphertext)
  );
  expect(plaintext.at(-1)).toBe(0x02); // last-record delimiter
  return JSON.parse(new TextDecoder().decode(plaintext.slice(0, -1)));
}

/** Checks the VAPID JWT's claims and its ES256 signature against the `k` public key. */
async function verifyVapid(authorization: string, endpoint: string): Promise<void> {
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(authorization);
  expect(match).not.toBeNull();
  const [header, claims, signature] = match![1].split(".");
  const publicKey = await crypto.subtle.importKey(
    "raw",
    base64UrlDecode(match![2]),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    publicKey,
    base64UrlDecode(signature),
    new TextEncoder().encode(`${header}.${claims}`)
  );
  expect(valid).toBe(true);
  const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(claims))) as {
    aud: string;
    exp: number;
    sub: string;
  };
  expect(payload.aud).toBe(new URL(endpoint).origin);
  expect(payload.sub).toBe(env.VAPID_SUBJECT);
  expect(payload.exp).toBeGreaterThan(Date.now() / 1000);
}

async function deviceCount(userId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM push_devices WHERE user_id = ?1")
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for condition");
}

beforeEach(async () => {
  ipCounter = 0;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM push_tickets"),
    env.DB.prepare("DELETE FROM push_devices"),
    env.DB.prepare("DELETE FROM notifications"),
    env.DB.prepare("DELETE FROM reminders"),
    env.DB.prepare("DELETE FROM conversations"),
    env.DB.prepare("DELETE FROM email_tokens"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM rate_limits"),
    env.DB.prepare("DELETE FROM users"),
  ]);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("notifications API", () => {
  it("requires authentication", async () => {
    expect((await api(null, NOTIFICATIONS)).status).toBe(401);
    expect((await api(null, `${NOTIFICATIONS}/devices`, "POST", {})).status).toBe(401);
  });

  it("sends a test notification to registered devices and lists it", async () => {
    const user = await register("notify-a@example.com");
    expect(await list(user.token)).toEqual({ notifications: [], unreadCount: 0, nextCursor: null });

    const token = expoToken("phone-a");
    await registerExpo(user, token);

    const res = await api(user.token, `${NOTIFICATIONS}/test`, "POST");
    expect(res.status).toBe(201);
    const body = (await res.json()) as { notification: Notification; delivered: number };
    expect(body.delivered).toBe(1);
    expect(body.notification).toMatchObject({ type: "system", title: "Test notification", readAt: null });

    expect(expoSent).toHaveLength(1);
    expect(expoSent[0]).toMatchObject({
      to: token,
      title: "Test notification",
      badge: 1,
      channelId: "default",
      data: { notificationId: body.notification.id, url: "/profile/notifications" },
    });
    expect(expoAuth[0]).toBe("Bearer expo_test_token");

    // The ticket is kept until its receipt is checked.
    const tickets = await env.DB.prepare("SELECT COUNT(*) AS count FROM push_tickets").first<{
      count: number;
    }>();
    expect(tickets?.count).toBe(1);

    const listed = await list(user.token);
    expect(listed.unreadCount).toBe(1);
    expect(listed.notifications.map((n) => n.id)).toEqual([body.notification.id]);
  });

  it("marks notifications read, deletes them and clears the list", async () => {
    const user = await register("notify-b@example.com");
    const a = (await notifyUser(env, { userId: user.id, type: "system", title: "A", body: "" })).notification;
    const b = (await notifyUser(env, { userId: user.id, type: "system", title: "B", body: "" })).notification;
    await notifyUser(env, { userId: user.id, type: "system", title: "C", body: "" });

    const unread = await api(user.token, `${NOTIFICATIONS}/unread-count`);
    expect(await unread.json()).toEqual({ unreadCount: 3 });

    const read = await api(user.token, `${NOTIFICATIONS}/${a.id}/read`, "POST");
    expect(read.status).toBe(200);
    const readBody = (await read.json()) as { notification: Notification; unreadCount: number };
    expect(readBody.notification.readAt).not.toBeNull();
    expect(readBody.unreadCount).toBe(2);

    expect((await api(user.token, `${NOTIFICATIONS}/${b.id}`, "DELETE")).status).toBe(204);
    expect((await api(user.token, `${NOTIFICATIONS}/${b.id}`, "DELETE")).status).toBe(404);

    expect(await (await api(user.token, `${NOTIFICATIONS}/read-all`, "POST")).json()).toEqual({
      unreadCount: 0,
    });
    const afterReadAll = await list(user.token);
    expect(afterReadAll.notifications).toHaveLength(2);
    expect(afterReadAll.notifications.every((n) => n.readAt !== null)).toBe(true);

    expect((await api(user.token, NOTIFICATIONS, "DELETE")).status).toBe(204);
    expect((await list(user.token)).notifications).toEqual([]);
  });

  it("pages with a cursor, newest first", async () => {
    const user = await register("notify-page@example.com");
    const base = Date.parse("2026-12-01T00:00:00.000Z");
    await env.DB.batch(
      Array.from({ length: 35 }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO notifications (id, user_id, type, group_key, title, body, created_at)
           VALUES (?1, ?2, 'system', ?1, ?3, '', ?4)`
        ).bind(
          `n-${String(i).padStart(2, "0")}`,
          user.id,
          `#${i}`,
          // Pairs share a timestamp so the id tie-breaker is exercised.
          new Date(base + Math.floor(i / 2) * MINUTE).toISOString()
        )
      )
    );

    const first = await list(user.token);
    expect(first.notifications).toHaveLength(30);
    expect(first.notifications[0].id).toBe("n-34");
    expect(first.nextCursor).not.toBeNull();

    const second = await list(user.token, `?cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.notifications, ...second.notifications].map((n) => n.id);
    expect(ids).toHaveLength(35);
    expect(new Set(ids).size).toBe(35);
    expect(ids.at(-1)).toBe("n-00");

    expect((await api(user.token, `${NOTIFICATIONS}?cursor=nope`)).status).toBe(400);
  });

  it("keeps notifications private to their owner", async () => {
    const owner = await register("notify-owner@example.com");
    const other = await register("notify-other@example.com");
    const { notification } = await notifyUser(env, {
      userId: owner.id,
      type: "system",
      title: "Mine",
      body: "",
    });

    expect((await list(other.token)).notifications).toEqual([]);
    expect((await api(other.token, `${NOTIFICATIONS}/${notification.id}/read`, "POST")).status).toBe(404);
    expect((await api(other.token, `${NOTIFICATIONS}/${notification.id}`, "DELETE")).status).toBe(404);
    expect((await list(owner.token)).unreadCount).toBe(1);
  });
});

describe("push devices", () => {
  it("validates device registrations", async () => {
    const user = await register("device-a@example.com");
    const bad = [
      {},
      { kind: "sms" },
      { kind: "expo", token: "not-a-token", platform: "ios" },
      { kind: "expo", token: expoToken("x"), platform: "web" },
      { kind: "web", subscription: { endpoint: "https://evil.example.com/push", keys: { p256dh: "a", auth: "b" } } },
      { kind: "web", subscription: { endpoint: "http://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "a", auth: "b" } } },
      { kind: "web", subscription: { endpoint: "https://fcm.googleapis.com.evil.com/x", keys: { p256dh: "a", auth: "b" } } },
      { kind: "web", subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "a b", auth: "b" } } },
    ];
    for (const body of bad) {
      expect((await api(user.token, `${NOTIFICATIONS}/devices`, "POST", body)).status).toBe(400);
    }
    expect(await deviceCount(user.id)).toBe(0);
  });

  it("moves a token to whoever registers it last and unregisters on request", async () => {
    const first = await register("device-first@example.com");
    const second = await register("device-second@example.com");
    const token = expoToken("shared-phone");

    await registerExpo(first, token, "android");
    await registerExpo(first, token, "android"); // idempotent
    expect(await deviceCount(first.id)).toBe(1);

    await registerExpo(second, token, "android");
    expect(await deviceCount(first.id)).toBe(0);
    expect(await deviceCount(second.id)).toBe(1);

    const del = await api(second.token, `${NOTIFICATIONS}/devices`, "DELETE", { token });
    expect(del.status).toBe(204);
    expect(await deviceCount(second.id)).toBe(0);
  });

  it("removes the session's devices when the user signs out", async () => {
    const user = await register("device-logout@example.com");
    await registerExpo(user, expoToken("logout-phone"));
    expect(await deviceCount(user.id)).toBe(1);

    expect((await api(user.token, `${AUTH}/logout`, "POST")).status).toBe(204);
    expect(await deviceCount(user.id)).toBe(0);
  });

  it("drops devices Expo reports as not registered, at send time and from receipts", async () => {
    const user = await register("device-gone@example.com");
    const gone = expoToken("uninstalled");
    const kept = expoToken("still-here");
    await registerExpo(user, gone);
    await registerExpo(user, kept);

    unregisteredTokens.add(gone);
    const { push } = await notifyUser(env, { userId: user.id, type: "system", title: "Hi", body: "" });
    expect(push).toEqual({ expo: 1, web: 0, removed: 1 });
    expect(await deviceCount(user.id)).toBe(1);

    // The remaining device later turns out to be gone too: its receipt says so.
    const ticket = await env.DB.prepare("SELECT id FROM push_tickets").first<{ id: string }>();
    receipts[ticket!.id] = { status: "error", details: { error: "DeviceNotRegistered" } };

    // Not checked before 15 minutes have passed.
    expect(await checkPushReceipts(env, new Date())).toEqual({ checked: 0, removed: 0 });
    const result = await checkPushReceipts(env, new Date(Date.now() + 16 * MINUTE));
    expect(result).toEqual({ checked: 1, removed: 1 });
    expect(await deviceCount(user.id)).toBe(0);
    const left = await env.DB.prepare("SELECT COUNT(*) AS count FROM push_tickets").first<{ count: number }>();
    expect(left?.count).toBe(0);
  });

  it("sends encrypted Web Push with VAPID and drops expired subscriptions", async () => {
    const user = await register("device-web@example.com");

    const keyRes = await api(user.token, `${NOTIFICATIONS}/web-push-key`);
    expect(((await keyRes.json()) as { publicKey: string | null }).publicKey).toBe(
      env.VAPID_PUBLIC_KEY
    );

    const subscription = await webSubscription("https://fcm.googleapis.com/fcm/send/browser-1");
    const res = await api(user.token, `${NOTIFICATIONS}/devices`, "POST", {
      kind: "web",
      subscription: subscription.json,
    });
    expect(res.status).toBe(201);

    const { notification, push } = await notifyUser(env, {
      userId: user.id,
      type: "system",
      title: "Web",
      body: "Hi",
      url: "/profile/notifications",
    });
    expect(push).toEqual({ expo: 0, web: 1, removed: 0 });
    expect(webSent).toHaveLength(1);
    const sent = webSent[0];
    expect(sent.endpoint).toBe(subscription.json.endpoint);
    expect(sent.headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(sent.headers.get("TTL")).toBe("86400");
    await verifyVapid(sent.headers.get("Authorization")!, sent.endpoint);
    expect(await decryptWebPush(sent.body, subscription)).toEqual({
      title: "Web",
      body: "Hi",
      url: "/profile/notifications",
      tag: notification.id,
      notificationId: notification.id,
      badge: 1,
    });

    webBehavior.status = 410;
    const again = await notifyUser(env, { userId: user.id, type: "system", title: "Web", body: "Bye" });
    expect(again.push).toEqual({ expo: 0, web: 0, removed: 1 });
    expect(await deviceCount(user.id)).toBe(0);
  });
});

describe("notification sources", () => {
  it("pushes chat messages to a recipient who is not in the chat, collapsed per conversation", async () => {
    const alice = await register("chat-alice@example.com", "alice");
    const bob = await register("chat-bob@example.com", "bob");
    const bobPhone = expoToken("bob-phone");
    await registerExpo(bob, bobPhone);

    const direct = await api(alice.token, `${CHATS}/direct`, "POST", { peerUserId: bob.id });
    expect(direct.status).toBe(201);
    const conversationId = ((await direct.json()) as { conversation: { id: string } }).conversation.id;

    const send = (text: string) =>
      api(alice.token, `${CHATS}/${conversationId}/messages`, "POST", { text });
    expect((await send("Hello Bob")).status).toBe(201);
    await waitFor(() => expoSent.length === 1);
    expect(expoSent[0]).toMatchObject({
      to: bobPhone,
      title: "@alice",
      body: "Hello Bob",
      channelId: "chat",
      threadId: `chat:${conversationId}`,
      data: { url: `/chat/${conversationId}` },
    });

    expect((await send("Are you there?")).status).toBe(201);
    await waitFor(() => expoSent.length === 2);

    const bobList = await list(bob.token);
    expect(bobList.notifications).toHaveLength(1);
    expect(bobList.notifications[0]).toMatchObject({
      type: "chat",
      title: "@alice",
      body: "Are you there?",
      count: 2,
      readAt: null,
    });
    // The sender gets nothing.
    expect((await list(alice.token)).notifications).toEqual([]);

    // Reading the chat clears its notification.
    const read = await api(bob.token, `${CHATS}/${conversationId}/read`, "POST", { readSeq: 2 });
    expect(read.status).toBe(200);
    await waitFor(async () => (await list(bob.token)).unreadCount === 0);
  });

  it("takes a deleted chat message out of the recipient's notifications", async () => {
    const alice = await register("chat-alice@example.com", "alice");
    const bob = await register("chat-bob@example.com", "bob");
    const direct = await api(alice.token, `${CHATS}/direct`, "POST", { peerUserId: bob.id });
    const conversationId = ((await direct.json()) as { conversation: { id: string } }).conversation.id;
    const messagesUrl = `${CHATS}/${conversationId}/messages`;
    const send = async (text: string) => {
      const res = await api(alice.token, messagesUrl, "POST", { text });
      const { message } = (await res.json()) as { message: { id: string } };
      await waitFor(async () => (await list(bob.token)).notifications[0]?.body === text);
      return message.id;
    };
    const first = await send("Hello Bob");
    const second = await send("Wrong chat");

    expect((await api(alice.token, `${messagesUrl}/${second}`, "DELETE")).status).toBe(204);
    expect((await list(bob.token)).notifications).toMatchObject([{ body: "Hello Bob", count: 1 }]);

    expect((await api(alice.token, `${messagesUrl}/${first}`, "DELETE")).status).toBe(204);
    expect((await list(bob.token)).notifications).toEqual([]);
  });

  it("pushes due reminders to the owner's devices", async () => {
    const user = await register("reminder-push@example.com");
    const phone = expoToken("reminder-phone");
    await registerExpo(user, phone, "android");

    const created = await api(user.token, REMINDERS, "POST", {
      title: "Water the plants",
      notes: "Balcony too",
      remindAt: new Date(Date.now() + 5 * MINUTE).toISOString(),
    });
    expect(created.status).toBe(201);

    const result = await runDueReminders(env, new Date(Date.now() + 6 * MINUTE));
    expect(result).toMatchObject({ due: 1, sent: 1, pushed: 1 });
    expect(expoSent).toHaveLength(1);
    expect(expoSent[0]).toMatchObject({
      to: phone,
      title: "Water the plants",
      body: "Balcony too",
      data: { url: "/automations" },
    });

    const listed = await list(user.token);
    expect(listed.notifications).toHaveLength(1);
    expect(listed.notifications[0]).toMatchObject({ type: "reminder", title: "Water the plants" });
  });
});
