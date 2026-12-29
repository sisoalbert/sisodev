import type { AgentAppearance } from "./agents.ts";
import { avatarUrl } from "./avatars.ts";
import type { VoiceMessage, VoiceUpdate } from "./voice.ts";

export const MAX_PREVIEW_LENGTH = 200;
export const MAX_CONVERSATIONS_LIST = 100;

export type PeerUser = {
  id: string;
  username: string;
  avatarUrl: string | null;
  /** Set when the peer is an AI agent: its display name and frog avatar (docs/agents.md). */
  agent?: AgentAppearance | null;
};

/** One emoji on a message and who added it, oldest reaction first. */
export type MessageReaction = {
  emoji: string;
  userIds: string[];
};

/** A note or reminder an agent's message is about, so the app can open it (docs/agents.md). */
export type MessageLink = {
  type: "note" | "reminder";
  id: string;
  /** As it was when the message was sent. */
  title: string;
};

/** A message's full set of reactions; `reactionsRev` only grows, so clients drop older ones. */
export type MessageReactionState = {
  reactions: MessageReaction[];
  reactionsRev: number;
};

export type MessageReactionUpdate = MessageReactionState & { messageId: string };

export type ChatMessage = MessageReactionState & {
  id: string;
  seq: number;
  clientId: string | null;
  senderId: string;
  text: string;
  createdAt: string;
  /** Set on a voice message; `text` is then VOICE_MESSAGE_TEXT (docs/voice-messages.md). */
  audio?: VoiceMessage;
  /** Set on an agent's message that saved or posted something the app can open. */
  links?: MessageLink[];
};

/** Different emojis one person can put on a message; another replaces their oldest. */
export const MAX_REACTIONS_PER_USER = 3;

/**
 * Adds or removes one person's reaction. Returns the same array when nothing changes. The rules
 * match the chat library's `toggleReaction`, which the app uses to show the result right away.
 */
export function withReaction(
  current: MessageReaction[],
  userId: string,
  emoji: string,
  active: boolean
): MessageReaction[] {
  const has = current.some((item) => item.emoji === emoji && item.userIds.includes(userId));
  if (has === active) {
    return current;
  }
  const without = (list: MessageReaction[], emojis: Set<string>) =>
    list
      .map((item) =>
        emojis.has(item.emoji)
          ? { ...item, userIds: item.userIds.filter((id) => id !== userId) }
          : item
      )
      .filter((item) => item.userIds.length > 0);

  if (!active) {
    return without(current, new Set([emoji]));
  }
  const own = current.filter((item) => item.userIds.includes(userId)).map((item) => item.emoji);
  const excess = Math.max(0, own.length - (MAX_REACTIONS_PER_USER - 1));
  const kept = without(current, new Set(own.slice(0, excess)));
  return kept.some((item) => item.emoji === emoji)
    ? kept.map((item) =>
        item.emoji === emoji ? { ...item, userIds: [...item.userIds, userId] } : item
      )
    : [...kept, { emoji, userIds: [userId] }];
}

export type ConversationLastMessage = {
  id: string;
  seq: number;
  text: string;
  senderId: string;
  createdAt: string;
};

export type ConversationSummary = {
  id: string;
  peer: PeerUser;
  lastMessage: ConversationLastMessage | null;
  unreadCount: number;
  myReadSeq: number;
  peerReadSeq: number;
  /** Monotonic snapshot version; clients ignore inbox events that are not newer. */
  syncVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type RoomServerEvent =
  | {
      type: "room.ready";
      myReadSeq: number;
      peerReadSeq: number;
      lastSeq: number;
      /** Recently deleted messages, so a client that was offline can drop its cached copies. */
      deletedMessageIds: string[];
      /** Messages whose reactions changed most recently, for the same reason. */
      reactionUpdates: MessageReactionUpdate[];
      /** The newest transcribed voice messages, for the same reason. */
      voiceUpdates: VoiceUpdate[];
    }
  | { type: "message.created"; message: ChatMessage }
  | { type: "message.deleted"; messageId: string }
  | ({ type: "message.reactions" } & MessageReactionUpdate)
  | ({ type: "message.voice" } & VoiceUpdate)
  | { type: "read.updated"; userId: string; readSeq: number; readAt: string }
  | { type: "error"; code: string; message: string; clientId?: string };

/**
 * Full per-recipient conversation state carried by every inbox state event, so a client can
 * apply the event with last-writer-wins on `version` regardless of delivery order.
 */
export type InboxConversationState = {
  conversationId: string;
  lastMessage: ConversationLastMessage | null;
  unreadCount: number;
  myReadSeq: number;
  peerReadSeq: number;
  version: number;
};

export type InboxServerEvent =
  | { type: "inbox.ready" }
  | ({ type: "conversation.updated"; updatedAt: string } & InboxConversationState)
  | ({ type: "conversation.read"; userId: string; readSeq: number } & InboxConversationState)
  | {
      type: "conversation.deleted";
      conversationId: string;
    };

/** Authoritative conversation state computed inside the ChatRoom at a given `version`. */
export type ConversationSnapshot = {
  version: number;
  lastMessage: ConversationLastMessage | null;
  userAReadSeq: number;
  userBReadSeq: number;
  userAUnreadCount: number;
  userBUnreadCount: number;
};

/** Builds the inbox event payload for one participant from a room snapshot. */
export function inboxStateForUser(
  conversationId: string,
  snapshot: ConversationSnapshot,
  isUserA: boolean
): InboxConversationState {
  return {
    conversationId,
    lastMessage: snapshot.lastMessage,
    unreadCount: isUserA ? snapshot.userAUnreadCount : snapshot.userBUnreadCount,
    myReadSeq: isUserA ? snapshot.userAReadSeq : snapshot.userBReadSeq,
    peerReadSeq: isUserA ? snapshot.userBReadSeq : snapshot.userAReadSeq,
    version: snapshot.version,
  };
}

export type ConversationMembership = {
  id: string;
  userAId: string;
  userBId: string;
};

type ConversationJoinRow = {
  id: string;
  user_a_id: string;
  user_b_id: string;
  last_message_id: string | null;
  last_message_seq: number;
  last_message_text: string | null;
  last_message_sender_id: string | null;
  last_message_at: string | null;
  user_a_read_seq: number;
  user_b_read_seq: number;
  user_a_unread_count: number;
  user_b_unread_count: number;
  sync_version: number;
  created_at: string;
  updated_at: string;
  peer_id: string;
  peer_username: string | null;
  peer_avatar_key: string | null;
  agent_name: string | null;
  agent_color: string | null;
  agent_eyes: number | null;
};

/** Returns a canonical ordered pair `[userAId, userBId]` satisfying `userAId < userBId`. */
export function canonicalPair(firstUserId: string, secondUserId: string): [string, string] {
  return firstUserId < secondUserId ? [firstUserId, secondUserId] : [secondUserId, firstUserId];
}

/**
 * Computes the exclusive upper bound for an index-backed UTF-16 prefix range scan
 * (`username >= prefix AND username < nextLexPrefix(prefix)`), avoiding SQLite `LIKE`
 * wildcard semantics on underscores.
 */
export function nextLexPrefix(prefix: string): string {
  const lastIndex = prefix.length - 1;
  return prefix.slice(0, lastIndex) + String.fromCharCode(prefix.charCodeAt(lastIndex) + 1);
}

export function truncatePreview(text: string): string {
  return text.length <= MAX_PREVIEW_LENGTH ? text : text.slice(0, MAX_PREVIEW_LENGTH);
}

function mapJoinRowToSummary(
  row: ConversationJoinRow,
  viewerUserId: string,
  assetsBaseUrl: string
): ConversationSummary {
  const isUserA = row.user_a_id === viewerUserId;
  const lastMessage: ConversationLastMessage | null =
    row.last_message_id &&
    row.last_message_text !== null &&
    row.last_message_sender_id &&
    row.last_message_at
      ? {
          id: row.last_message_id,
          seq: row.last_message_seq,
          text: row.last_message_text,
          senderId: row.last_message_sender_id,
          createdAt: row.last_message_at,
        }
      : null;

  return {
    id: row.id,
    peer: {
      id: row.peer_id,
      username: row.peer_username ?? "user",
      avatarUrl: avatarUrl(assetsBaseUrl, row.peer_avatar_key),
      agent:
        row.agent_name !== null && row.agent_color !== null && row.agent_eyes !== null
          ? {
              name: row.agent_name,
              color: row.agent_color as AgentAppearance["color"],
              eyes: row.agent_eyes,
            }
          : null,
    },
    lastMessage,
    unreadCount: isUserA ? row.user_a_unread_count : row.user_b_unread_count,
    myReadSeq: isUserA ? row.user_a_read_seq : row.user_b_read_seq,
    peerReadSeq: isUserA ? row.user_b_read_seq : row.user_a_read_seq,
    syncVersion: row.sync_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const CONVERSATION_SELECT_COLUMNS = `
  c.id,
  c.user_a_id,
  c.user_b_id,
  c.last_message_id,
  c.last_message_seq,
  c.last_message_text,
  c.last_message_sender_id,
  c.last_message_at,
  c.user_a_read_seq,
  c.user_b_read_seq,
  c.user_a_unread_count,
  c.user_b_unread_count,
  c.sync_version,
  c.created_at,
  c.updated_at,
  u.id AS peer_id,
  u.username AS peer_username,
  u.avatar_key AS peer_avatar_key,
  ag.name AS agent_name,
  ag.color AS agent_color,
  ag.eyes AS agent_eyes
`;

export async function listConversationsForUser(
  db: D1Database,
  userId: string,
  assetsBaseUrl: string
): Promise<ConversationSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT ${CONVERSATION_SELECT_COLUMNS}
       FROM conversations c
       INNER JOIN users u ON u.id = CASE WHEN c.user_a_id = ?1 THEN c.user_b_id ELSE c.user_a_id END
       LEFT JOIN agents ag ON ag.user_id = u.id
       WHERE c.user_a_id = ?1 OR c.user_b_id = ?1
       ORDER BY c.updated_at DESC
       LIMIT ?2`
    )
    .bind(userId, MAX_CONVERSATIONS_LIST)
    .all<ConversationJoinRow>();

  return results.map((row) => mapJoinRowToSummary(row, userId, assetsBaseUrl));
}

export async function loadConversationSummaryForUser(
  db: D1Database,
  conversationId: string,
  userId: string,
  assetsBaseUrl: string
): Promise<ConversationSummary | null> {
  const row = await db
    .prepare(
      `SELECT ${CONVERSATION_SELECT_COLUMNS}
       FROM conversations c
       INNER JOIN users u ON u.id = CASE WHEN c.user_a_id = ?2 THEN c.user_b_id ELSE c.user_a_id END
       LEFT JOIN agents ag ON ag.user_id = u.id
       WHERE c.id = ?1 AND (c.user_a_id = ?2 OR c.user_b_id = ?2)`
    )
    .bind(conversationId, userId)
    .first<ConversationJoinRow>();

  return row ? mapJoinRowToSummary(row, userId, assetsBaseUrl) : null;
}

export async function getConversationMembership(
  db: D1Database,
  conversationId: string,
  userId: string
): Promise<ConversationMembership | null> {
  const row = await db
    .prepare(
      `SELECT id, user_a_id, user_b_id
       FROM conversations
       WHERE id = ?1 AND (user_a_id = ?2 OR user_b_id = ?2)`
    )
    .bind(conversationId, userId)
    .first<{ id: string; user_a_id: string; user_b_id: string }>();

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    userAId: row.user_a_id,
    userBId: row.user_b_id,
  };
}

/**
 * Writes a ChatRoom snapshot into the D1 conversation index. The `sync_version < ?` guard makes
 * the write last-writer-wins by version, so a slow older write can never overwrite a newer one.
 * A snapshot without a last message (every message was deleted) clears the preview.
 * Returns whether the row was updated.
 */
export async function syncConversationSnapshot(
  db: D1Database,
  conversationId: string,
  snapshot: ConversationSnapshot
): Promise<boolean> {
  const last = snapshot.lastMessage;
  const result = await db
    .prepare(
      `UPDATE conversations
       SET last_message_id = ?2,
           last_message_seq = COALESCE(?3, 0),
           last_message_text = ?4,
           last_message_sender_id = ?5,
           last_message_at = ?6,
           user_a_read_seq = ?7,
           user_b_read_seq = ?8,
           user_a_unread_count = ?9,
           user_b_unread_count = ?10,
           updated_at = COALESCE(?6, created_at),
           sync_version = ?11
       WHERE id = ?1 AND sync_version < ?11`
    )
    .bind(
      conversationId,
      last?.id ?? null,
      last?.seq ?? null,
      last ? truncatePreview(last.text) : null,
      last?.senderId ?? null,
      last?.createdAt ?? null,
      snapshot.userAReadSeq,
      snapshot.userBReadSeq,
      snapshot.userAUnreadCount,
      snapshot.userBUnreadCount,
      snapshot.version
    )
    .run();
  return result.meta.changes > 0;
}
