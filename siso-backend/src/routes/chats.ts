import { Hono } from "hono";
import {
  canonicalPair,
  getConversationMembership,
  listConversationsForUser,
  loadConversationSummaryForUser,
} from "../lib/chats.ts";
import { deleteAssetObjects } from "../lib/note-assets.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import {
  MAX_CHAT_BODY_BYTES,
  readBoundedBytes,
  readBoundedJson,
  validateChatMessageInput,
  validateDirectChatInput,
  validateMarkReadInput,
  validateReactionInput,
  validateWsTicketInput,
} from "../lib/validation.ts";
import {
  detectVoiceType,
  MAX_VOICE_BYTES,
  parseVoiceDuration,
  parseWaveform,
  VOICE_MESSAGE_TEXT,
  voiceKey,
} from "../lib/voice.ts";
import { requireAuth } from "../middleware/auth.ts";
import {
  noStoreMiddleware,
  parseAllowedOrigins,
  requireCsrfForCookieAuth,
} from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

function parsePositiveIntParam(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return undefined;
  }
  return parsed;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseTicket(raw: string | undefined): { userId: string; secret: string } | null {
  if (!raw) {
    return null;
  }
  const dotIndex = raw.indexOf(".");
  if (dotIndex <= 0 || dotIndex === raw.length - 1) {
    return null;
  }
  const userId = raw.slice(0, dotIndex).trim();
  const secret = raw.slice(dotIndex + 1).trim();
  // Reject malformed ids up front: this runs before authentication.
  if (!UUID_REGEX.test(userId) || !secret) {
    return null;
  }
  return { userId, secret };
}

/**
 * Consumes a WebSocket ticket. The ticket's user id is attacker-controlled until the secret is
 * verified, and `getByName` instantiates (and bills) a Durable Object per distinct name, so only
 * ids of real users are allowed to reach their `UserInbox`.
 */
async function consumeWsTicket(
  env: AppEnv["Bindings"],
  ticket: { userId: string; secret: string },
  scope: string
): Promise<boolean> {
  const exists = await env.DB.prepare("SELECT 1 AS ok FROM users WHERE id = ?1")
    .bind(ticket.userId)
    .first<{ ok: number }>();
  if (!exists) {
    return false;
  }
  return env.USER_INBOXES.getByName(ticket.userId).consumeTicket(ticket.secret, scope);
}

function getClientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP")?.trim() || "unknown";
}

function checkWebSocketOrigin(request: Request, allowedOriginsRaw: string | undefined): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) {
    // Some native clients omit Origin; ticket auth still guards the socket.
    return true;
  }
  // React Native (iOS and Android) always sends the socket URL's own origin
  // (`https://<worker host>`) as Origin. A cross-site page cannot forge that value, so it is
  // safe to accept and is required for native apps to connect at all.
  if (origin === new URL(request.url).origin) {
    return true;
  }
  return parseAllowedOrigins(allowedOriginsRaw).has(origin);
}

export const chatsRoutes = new Hono<AppEnv>();

chatsRoutes.use("*", noStoreMiddleware);

// WebSocket upgrades authenticate via short-lived single-use tickets rather than Authorization
// headers because browser WebSocket APIs cannot send custom headers.
chatsRoutes.get("/ws", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    return c.json({ error: "Expected WebSocket upgrade" }, 426);
  }
  if (!checkWebSocketOrigin(c.req.raw, c.env.ALLOWED_ORIGINS)) {
    return c.json({ error: "Invalid request origin" }, 403);
  }

  const rateLimiter = new D1RateLimiter(c.env.DB);
  const ipKey = `ws-fail:ip:${getClientIp(c.req.raw)}`;
  const ipStatus = await rateLimiter.check(ipKey, RATE_LIMITS.wsUpgradeFailIp.limit);
  if (!ipStatus.allowed) {
    c.header("Retry-After", String(ipStatus.retryAfterSeconds));
    return c.json({ error: "Too many connection attempts. Please wait a moment." }, 429);
  }

  const parsed = parseTicket(c.req.query("ticket"));
  if (!parsed) {
    await rateLimiter.consume(
      ipKey,
      RATE_LIMITS.wsUpgradeFailIp.limit,
      RATE_LIMITS.wsUpgradeFailIp.windowSeconds
    );
    return c.json({ error: "Unauthorized" }, 401);
  }

  const valid = await consumeWsTicket(c.env, parsed, "inbox");
  if (!valid) {
    await rateLimiter.consume(
      ipKey,
      RATE_LIMITS.wsUpgradeFailIp.limit,
      RATE_LIMITS.wsUpgradeFailIp.windowSeconds
    );
    return c.json({ error: "Unauthorized" }, 401);
  }
  const inboxStub = c.env.USER_INBOXES.getByName(parsed.userId);

  const upgradeRequest = new Request(c.req.url, {
    method: "GET",
    headers: {
      Upgrade: "websocket",
      "X-Chat-User-Id": parsed.userId,
    },
  });
  return inboxStub.fetch(upgradeRequest);
});

chatsRoutes.get("/:id/ws", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    return c.json({ error: "Expected WebSocket upgrade" }, 426);
  }
  if (!checkWebSocketOrigin(c.req.raw, c.env.ALLOWED_ORIGINS)) {
    return c.json({ error: "Invalid request origin" }, 403);
  }

  const rateLimiter = new D1RateLimiter(c.env.DB);
  const ipKey = `ws-fail:ip:${getClientIp(c.req.raw)}`;
  const ipStatus = await rateLimiter.check(ipKey, RATE_LIMITS.wsUpgradeFailIp.limit);
  if (!ipStatus.allowed) {
    c.header("Retry-After", String(ipStatus.retryAfterSeconds));
    return c.json({ error: "Too many connection attempts. Please wait a moment." }, 429);
  }

  const conversationId = c.req.param("id");
  const parsed = parseTicket(c.req.query("ticket"));
  if (!parsed || !UUID_REGEX.test(conversationId)) {
    await rateLimiter.consume(
      ipKey,
      RATE_LIMITS.wsUpgradeFailIp.limit,
      RATE_LIMITS.wsUpgradeFailIp.windowSeconds
    );
    return c.json({ error: "Unauthorized" }, 401);
  }

  const valid = await consumeWsTicket(c.env, parsed, `room:${conversationId}`);
  if (!valid) {
    await rateLimiter.consume(
      ipKey,
      RATE_LIMITS.wsUpgradeFailIp.limit,
      RATE_LIMITS.wsUpgradeFailIp.windowSeconds
    );
    return c.json({ error: "Unauthorized" }, 401);
  }

  const membership = await getConversationMembership(c.env.DB, conversationId, parsed.userId);
  if (!membership) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  const roomStub = c.env.CHAT_ROOMS.getByName(conversationId);
  const upgradeRequest = new Request(c.req.url, {
    method: "GET",
    headers: {
      Upgrade: "websocket",
      "X-Chat-User-Id": parsed.userId,
      "X-Chat-Conversation-Id": membership.id,
      "X-Chat-User-A": membership.userAId,
      "X-Chat-User-B": membership.userBId,
    },
  });
  return roomStub.fetch(upgradeRequest);
});

// Authenticated REST endpoints.
chatsRoutes.get("/", requireAuth, async (c) => {
  const user = c.get("user");
  const conversations = await listConversationsForUser(
    c.env.DB,
    user.id,
    c.env.ASSETS_BASE_URL
  );
  return c.json({ conversations }, 200);
});

chatsRoutes.post("/ws-ticket", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateWsTicketInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  let scopeKey = "inbox";
  if (validated.scope === "room") {
    const membership = await getConversationMembership(c.env.DB, validated.conversationId, user.id);
    if (!membership) {
      return c.json({ error: "Conversation not found" }, 404);
    }
    scopeKey = `room:${membership.id}`;
  }

  const ticket = await c.env.USER_INBOXES.getByName(user.id).issueTicket(user.id, scopeKey);
  return c.json(ticket, 200);
});

chatsRoutes.post("/direct", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const rateLimiter = new D1RateLimiter(c.env.DB);
  const limitStatus = await rateLimiter.consume(
    `direct-chat:user:${user.id}`,
    RATE_LIMITS.openDirectChat.limit,
    RATE_LIMITS.openDirectChat.windowSeconds
  );
  if (!limitStatus.allowed) {
    c.header("Retry-After", String(limitStatus.retryAfterSeconds));
    return c.json({ error: "Too many requests. Please try again later." }, 429);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateDirectChatInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  if (validated.peerUserId === user.id) {
    return c.json({ error: "You cannot start a chat with yourself" }, 400);
  }

  const peer = await c.env.DB.prepare(
    `SELECT u.id, a.owner_id AS agent_owner_id
     FROM users u LEFT JOIN agents a ON a.user_id = u.id
     WHERE u.id = ?1`
  )
    .bind(validated.peerUserId)
    .first<{ id: string; agent_owner_id: string | null }>();
  // An agent is private to its owner: anyone else gets the same answer as for a missing user.
  if (!peer || (peer.agent_owner_id !== null && peer.agent_owner_id !== user.id)) {
    return c.json({ error: "User not found" }, 404);
  }

  const [userAId, userBId] = canonicalPair(user.id, peer.id);
  const nowIso = new Date().toISOString();
  const candidateId = crypto.randomUUID();

  const insertResult = await c.env.DB.prepare(
    `INSERT INTO conversations (id, user_a_id, user_b_id, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?4)
     ON CONFLICT(user_a_id, user_b_id) DO NOTHING`
  )
    .bind(candidateId, userAId, userBId, nowIso)
    .run();

  const row = await c.env.DB.prepare(
    "SELECT id FROM conversations WHERE user_a_id = ?1 AND user_b_id = ?2"
  )
    .bind(userAId, userBId)
    .first<{ id: string }>();

  if (!row) {
    return c.json({ error: "Could not open conversation" }, 500);
  }

  await c.env.CHAT_ROOMS.getByName(row.id).initRoom(row.id, userAId, userBId);

  const summary = await loadConversationSummaryForUser(
    c.env.DB,
    row.id,
    user.id,
    c.env.ASSETS_BASE_URL
  );
  if (!summary) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  const created = insertResult.meta.changes > 0;
  return c.json({ conversation: summary }, created ? 201 : 200);
});

chatsRoutes.get("/:id", requireAuth, async (c) => {
  const user = c.get("user");
  const summary = await loadConversationSummaryForUser(
    c.env.DB,
    c.req.param("id"),
    user.id,
    c.env.ASSETS_BASE_URL
  );
  if (!summary) {
    return c.json({ error: "Conversation not found" }, 404);
  }
  return c.json({ conversation: summary }, 200);
});

chatsRoutes.get("/:id/messages", requireAuth, async (c) => {
  const user = c.get("user");
  const conversationId = c.req.param("id");

  const membership = await getConversationMembership(c.env.DB, conversationId, user.id);
  if (!membership) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  const rawBefore = c.req.query("beforeSeq");
  const rawAfter = c.req.query("afterSeq");
  const rawLimit = c.req.query("limit");

  const beforeSeq = parsePositiveIntParam(rawBefore);
  const afterSeq = parsePositiveIntParam(rawAfter);
  const limit = parsePositiveIntParam(rawLimit);

  if (rawBefore !== undefined && beforeSeq === undefined) {
    return c.json({ error: "beforeSeq must be a non-negative integer" }, 400);
  }
  if (rawAfter !== undefined && afterSeq === undefined) {
    return c.json({ error: "afterSeq must be a non-negative integer" }, 400);
  }
  if (rawLimit !== undefined && (limit === undefined || limit < 1)) {
    return c.json({ error: "limit must be a positive integer" }, 400);
  }
  if (beforeSeq !== undefined && afterSeq !== undefined) {
    return c.json({ error: "Specify either beforeSeq or afterSeq, not both" }, 400);
  }

  const page = await c.env.CHAT_ROOMS.getByName(conversationId).getMessages({
    userId: user.id,
    conversationId: membership.id,
    userAId: membership.userAId,
    userBId: membership.userBId,
    beforeSeq,
    afterSeq,
    limit,
  });

  return c.json(page, 200);
});

chatsRoutes.post("/:id/messages", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const conversationId = c.req.param("id");

  const membership = await getConversationMembership(c.env.DB, conversationId, user.id);
  if (!membership) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  const parsed = await readBoundedJson(c.req.raw, MAX_CHAT_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateChatMessageInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const result = await c.env.CHAT_ROOMS.getByName(conversationId).sendMessage({
    senderId: user.id,
    text: validated.text,
    clientId: validated.clientId,
    conversationId: membership.id,
    userAId: membership.userAId,
    userBId: membership.userBId,
  });

  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }

  return c.json(
    {
      message: result.message,
      myReadSeq: result.myReadSeq,
      peerReadSeq: result.peerReadSeq,
    },
    result.duplicate ? 200 : 201
  );
});

/**
 * Sends a voice message: the body is the recording, `clientId`, `duration` (seconds) and `waveform`
 * are query parameters. Safe to retry with the same `clientId` (docs/voice-messages.md).
 */
chatsRoutes.post("/:id/voice", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const conversationId = c.req.param("id");

  const membership = await getConversationMembership(c.env.DB, conversationId, user.id);
  if (!membership) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  const input = validateChatMessageInput({
    text: VOICE_MESSAGE_TEXT,
    clientId: c.req.query("clientId"),
  });
  if (!input.ok || !input.clientId) {
    return c.json({ error: "A valid clientId is required" }, 400);
  }
  const duration = parseVoiceDuration(c.req.query("duration"));
  if (duration === null) {
    return c.json({ error: "Voice messages can be up to 5 minutes long" }, 400);
  }

  const limit = await new D1RateLimiter(c.env.DB).consume(
    `voice-message:user:${user.id}`,
    RATE_LIMITS.voiceMessageUser.limit,
    RATE_LIMITS.voiceMessageUser.windowSeconds
  );
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.json({ error: "Too many voice messages. Please try again later." }, 429);
  }

  const body = await readBoundedBytes(c.req.raw, MAX_VOICE_BYTES);
  if (!body.ok) {
    return c.json({ error: body.error }, body.status);
  }
  const mime = detectVoiceType(body.bytes);
  if (!mime) {
    return c.json({ error: "Unsupported audio format" }, 400);
  }

  const key = voiceKey(membership.id);
  await c.env.NOTE_FILES.put(key, body.bytes, { httpMetadata: { contentType: mime } });

  let created = false;
  try {
    const result = await c.env.CHAT_ROOMS.getByName(conversationId).sendMessage({
      senderId: user.id,
      text: VOICE_MESSAGE_TEXT,
      clientId: input.clientId,
      conversationId: membership.id,
      userAId: membership.userAId,
      userBId: membership.userBId,
      voice: {
        key,
        mime,
        bytes: body.bytes.byteLength,
        duration,
        waveform: parseWaveform(c.req.query("waveform")),
      },
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    created = !result.duplicate;
    return c.json(
      {
        message: result.message,
        myReadSeq: result.myReadSeq,
        peerReadSeq: result.peerReadSeq,
      },
      created ? 201 : 200
    );
  } finally {
    // Refused, or a retry of one that was already sent: this copy belongs to no message.
    if (!created) {
      await deleteAssetObjects(c.env.NOTE_FILES, [key]);
    }
  }
});

/** The recording of a voice message, for the two people in the chat only. */
chatsRoutes.get("/:id/messages/:messageId/audio", requireAuth, async (c) => {
  const conversationId = c.req.param("id");
  const membership = await getConversationMembership(c.env.DB, conversationId, c.get("user").id);
  const voice = membership
    ? await c.env.CHAT_ROOMS.getByName(conversationId).getVoice(c.req.param("messageId"))
    : null;
  const object = voice ? await c.env.NOTE_FILES.get(voice.key) : null;
  if (!voice || !object) {
    return c.json({ error: "Voice message not found" }, 404);
  }
  return c.body(object.body, 200, {
    "Content-Type": voice.mime,
    "Content-Length": String(object.size),
  });
});

/**
 * Adds (`active: true`) or removes the caller's emoji on a message. The body says the wanted state
 * rather than "toggle", so sending it twice is harmless.
 */
chatsRoutes.put(
  "/:id/messages/:messageId/reactions",
  requireAuth,
  requireCsrfForCookieAuth,
  async (c) => {
    const user = c.get("user");
    const conversationId = c.req.param("id");

    const membership = await getConversationMembership(c.env.DB, conversationId, user.id);
    if (!membership) {
      return c.json({ error: "Conversation not found" }, 404);
    }

    const parsed = await readBoundedJson(c.req.raw);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, parsed.status);
    }
    const validated = validateReactionInput(parsed.data);
    if (!validated.ok) {
      return c.json({ error: validated.error }, 400);
    }

    const result = await c.env.CHAT_ROOMS.getByName(conversationId).setReaction({
      userId: user.id,
      messageId: c.req.param("messageId"),
      emoji: validated.emoji,
      active: validated.active,
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json({ reactions: result.reactions, reactionsRev: result.reactionsRev }, 200);
  }
);

/** Deletes one message for both participants (docs/chats.md, Deleting messages). */
chatsRoutes.delete("/:id/messages/:messageId", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const conversationId = c.req.param("id");

  const membership = await getConversationMembership(c.env.DB, conversationId, user.id);
  if (!membership) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  const result = await c.env.CHAT_ROOMS.getByName(conversationId).deleteMessage({
    userId: user.id,
    messageId: c.req.param("messageId"),
  });
  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }
  return c.body(null, 204);
});

chatsRoutes.post("/:id/read", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const conversationId = c.req.param("id");

  const membership = await getConversationMembership(c.env.DB, conversationId, user.id);
  if (!membership) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateMarkReadInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const result = await c.env.CHAT_ROOMS.getByName(conversationId).markRead({
    userId: user.id,
    readSeq: validated.readSeq,
    conversationId: membership.id,
    userAId: membership.userAId,
    userBId: membership.userBId,
  });

  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }

  return c.json(
    {
      readSeq: result.readSeq,
      unreadCount: result.unreadCount,
    },
    200
  );
});
