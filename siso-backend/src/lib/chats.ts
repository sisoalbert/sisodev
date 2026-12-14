import { avatarUrl } from "./avatars.ts";

export const MAX_PREVIEW_LENGTH = 200;
export const MAX_CONVERSATIONS_LIST = 100;

export type PeerUser = {
  id: string;
  username: string;
  avatarUrl: string | null;
};

export type ChatMessage = {
  id: string;
  seq: number;
  clientId: string | null;
  senderId: string;
  text: string;
  createdAt: string;
};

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
  createdAt: string;
  updatedAt: string;
};

export type RoomServerEvent =
  | { type: "room.ready"; myReadSeq: number; peerReadSeq: number; lastSeq: number }
  | { type: "message.created"; message: ChatMessage }
  | { type: "read.updated"; userId: string; readSeq: number; readAt: string }
  | { type: "error"; code: string; message: string; clientId?: string };

export type InboxServerEvent =
  | { type: "inbox.ready" }
  | {
      type: "conversation.updated";
      conversationId: string;
      lastMessage: ConversationLastMessage;
      unreadCount: number;
      myReadSeq: number;
      peerReadSeq: number;
      updatedAt: string;
    }
  | {
      type: "conversation.read";
      conversationId: string;
      userId: string;
      readSeq: number;
      unreadCount?: number;
    }
  | {
      type: "conversation.deleted";
      conversationId: string;
    };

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
  created_at: string;
  updated_at: string;
  peer_id: string;
  peer_username: string | null;
  peer_avatar_key: string | null;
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
    },
    lastMessage,
    unreadCount: isUserA ? row.user_a_unread_count : row.user_b_unread_count,
    myReadSeq: isUserA ? row.user_a_read_seq : row.user_b_read_seq,
    peerReadSeq: isUserA ? row.user_b_read_seq : row.user_a_read_seq,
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
  c.created_at,
  c.updated_at,
  u.id AS peer_id,
  u.username AS peer_username,
  u.avatar_key AS peer_avatar_key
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
       WHERE c.user_a_id = ?1 OR c.user_b_id = ?1
       ORDER BY COALESCE(c.last_message_at, c.created_at) DESC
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

export async function updateConversationSummaryAfterMessage(
  db: D1Database,
  input: {
    conversationId: string;
    message: ConversationLastMessage;
    userAReadSeq: number;
    userBReadSeq: number;
    userAUnreadCount: number;
    userBUnreadCount: number;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE conversations
       SET last_message_id = ?2,
           last_message_seq = ?3,
           last_message_text = ?4,
           last_message_sender_id = ?5,
           last_message_at = ?6,
           user_a_read_seq = ?7,
           user_b_read_seq = ?8,
           user_a_unread_count = ?9,
           user_b_unread_count = ?10,
           updated_at = ?6
       WHERE id = ?1 AND last_message_seq <= ?3`
    )
    .bind(
      input.conversationId,
      input.message.id,
      input.message.seq,
      truncatePreview(input.message.text),
      input.message.senderId,
      input.message.createdAt,
      input.userAReadSeq,
      input.userBReadSeq,
      input.userAUnreadCount,
      input.userBUnreadCount
    )
    .run();
}

export async function updateConversationReadWatermark(
  db: D1Database,
  input: {
    conversationId: string;
    isUserA: boolean;
    readSeq: number;
    unreadCount: number;
  }
): Promise<void> {
  const sql = input.isUserA
    ? `UPDATE conversations
       SET user_a_read_seq = MAX(user_a_read_seq, ?2),
           user_a_unread_count = ?3
       WHERE id = ?1`
    : `UPDATE conversations
       SET user_b_read_seq = MAX(user_b_read_seq, ?2),
           user_b_unread_count = ?3
       WHERE id = ?1`;

  await db.prepare(sql).bind(input.conversationId, input.readSeq, input.unreadCount).run();
}
