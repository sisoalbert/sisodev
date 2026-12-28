import { API_BASE_URL, AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';
import type { AgentAppearance } from '@/lib/frog';

export const MAX_CHAT_MESSAGE_LENGTH = 4000;

export type PeerUser = {
  id: string;
  username: string;
  avatarUrl: string | null;
  /** Set when the peer is an AI agent (docs/agents.md); search results never carry it. */
  agent?: AgentAppearance | null;
};

export type MessageReaction = {
  emoji: string;
  userIds: string[];
};

/** A message's full set of reactions; a higher `reactionsRev` is newer. */
export type MessageReactionState = {
  reactions: MessageReaction[];
  reactionsRev: number;
};

export type MessageReactionUpdate = MessageReactionState & { messageId: string };

/** The reaction fields are missing from a server older than reactions. */
export type ChatMessage = Partial<MessageReactionState> & {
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
  /** Monotonic snapshot version; inbox events that are not newer are ignored. */
  syncVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type MessagePageResponse = {
  messages: ChatMessage[];
  hasMore: boolean;
  myReadSeq: number;
  peerReadSeq: number;
};

export type RoomServerEvent =
  | {
      type: 'room.ready';
      myReadSeq: number;
      peerReadSeq: number;
      lastSeq: number;
      /** Recently deleted messages; missing from a server older than message deletion. */
      deletedMessageIds?: string[];
      /** Recent reaction changes; missing from a server older than reactions. */
      reactionUpdates?: MessageReactionUpdate[];
    }
  | { type: 'message.created'; message: ChatMessage }
  | { type: 'message.deleted'; messageId: string }
  | ({ type: 'message.reactions' } & MessageReactionUpdate)
  | { type: 'read.updated'; userId: string; readSeq: number; readAt: string }
  | { type: 'error'; code: string; message: string; clientId?: string };

export type InboxConversationState = {
  conversationId: string;
  lastMessage: ConversationLastMessage | null;
  unreadCount: number;
  myReadSeq: number;
  peerReadSeq: number;
  version: number;
};

export type InboxServerEvent =
  | { type: 'inbox.ready' }
  | ({ type: 'conversation.updated'; updatedAt: string } & InboxConversationState)
  | ({ type: 'conversation.read'; userId: string; readSeq: number } & InboxConversationState)
  | {
      type: 'conversation.deleted';
      conversationId: string;
    };

function authHeaders(token: string, json = false): Record<string, string> {
  return json
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    : { Authorization: `Bearer ${token}` };
}

async function expectOk(response: Response): Promise<Response> {
  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
  return response;
}

export function buildWebSocketUrl(path: string): string {
  const wsBase = API_BASE_URL.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  return `${wsBase}${path}`;
}

export function generateClientId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const time = Date.now().toString(36);
  const randA = Math.random().toString(36).slice(2, 12);
  const randB = Math.random().toString(36).slice(2, 10);
  return `${time}-${randA}-${randB}`;
}

export async function searchUsers(token: string, query: string): Promise<PeerUser[]> {
  const response = await expectOk(
    await authFetch(`/api/v1/users/search?q=${encodeURIComponent(query)}`, {
      method: 'GET',
      headers: authHeaders(token),
    })
  );
  return ((await response.json()) as { users: PeerUser[] }).users;
}

export async function listConversations(token: string): Promise<ConversationSummary[]> {
  const response = await expectOk(
    await authFetch('/api/v1/chats', {
      method: 'GET',
      headers: authHeaders(token),
    })
  );
  return ((await response.json()) as { conversations: ConversationSummary[] }).conversations;
}

export async function getConversation(
  token: string,
  conversationId: string
): Promise<ConversationSummary> {
  const response = await expectOk(
    await authFetch(`/api/v1/chats/${encodeURIComponent(conversationId)}`, {
      method: 'GET',
      headers: authHeaders(token),
    })
  );
  return ((await response.json()) as { conversation: ConversationSummary }).conversation;
}

export async function openDirectChat(
  token: string,
  peerUserId: string
): Promise<ConversationSummary> {
  const response = await expectOk(
    await authFetch('/api/v1/chats/direct', {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify({ peerUserId }),
    })
  );
  return ((await response.json()) as { conversation: ConversationSummary }).conversation;
}

export async function listMessages(
  token: string,
  conversationId: string,
  options: { beforeSeq?: number; afterSeq?: number; limit?: number } = {}
): Promise<MessagePageResponse> {
  const params = new URLSearchParams();
  if (options.beforeSeq !== undefined) params.set('beforeSeq', String(options.beforeSeq));
  if (options.afterSeq !== undefined) params.set('afterSeq', String(options.afterSeq));
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  const queryString = params.toString();

  const response = await expectOk(
    await authFetch(
      `/api/v1/chats/${encodeURIComponent(conversationId)}/messages${queryString ? `?${queryString}` : ''}`,
      {
        method: 'GET',
        headers: authHeaders(token),
      }
    )
  );
  return (await response.json()) as MessagePageResponse;
}

export async function sendMessageHttp(
  token: string,
  conversationId: string,
  input: { text: string; clientId?: string }
): Promise<{ message: ChatMessage; myReadSeq: number; peerReadSeq: number }> {
  const response = await expectOk(
    await authFetch(`/api/v1/chats/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify(input),
    })
  );
  return (await response.json()) as {
    message: ChatMessage;
    myReadSeq: number;
    peerReadSeq: number;
  };
}

/** Adds (`active`) or removes your emoji on a message. Returns the message's reactions after it. */
export async function setMessageReaction(
  token: string,
  conversationId: string,
  messageId: string,
  input: { emoji: string; active: boolean }
): Promise<MessageReactionState> {
  const response = await expectOk(
    await authFetch(
      `/api/v1/chats/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/reactions`,
      {
        method: 'PUT',
        headers: authHeaders(token, true),
        body: JSON.stringify(input),
      }
    )
  );
  return (await response.json()) as MessageReactionState;
}

/** Deletes a message for both participants. A message that is already gone counts as deleted. */
export async function deleteMessage(
  token: string,
  conversationId: string,
  messageId: string
): Promise<void> {
  const response = await authFetch(
    `/api/v1/chats/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: 'DELETE',
      headers: authHeaders(token),
    }
  );
  if (response.status !== 404) {
    await expectOk(response);
  }
}

export async function markConversationRead(
  token: string,
  conversationId: string,
  readSeq: number
): Promise<{ readSeq: number; unreadCount: number }> {
  const response = await expectOk(
    await authFetch(`/api/v1/chats/${encodeURIComponent(conversationId)}/read`, {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify({ readSeq }),
    })
  );
  return (await response.json()) as { readSeq: number; unreadCount: number };
}

export async function requestWsTicket(
  token: string,
  payload: { scope: 'inbox' } | { scope: 'room'; conversationId: string }
): Promise<{ ticket: string; expiresAt: string }> {
  const response = await expectOk(
    await authFetch('/api/v1/chats/ws-ticket', {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify(payload),
    })
  );
  return (await response.json()) as { ticket: string; expiresAt: string };
}
