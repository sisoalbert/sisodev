import { create } from 'zustand';

import { AuthApiError } from '@/lib/auth-api';
import {
  type ChatMessage,
  type ConversationSummary,
  getConversation,
  type InboxServerEvent,
  listConversations,
  listMessages,
  type MessageReaction,
  type MessageReactionUpdate,
  openDirectChat as openDirectChatRequest,
} from '@/lib/chat-api';

export type ChatMessageItem = {
  id: string;
  seq: number | null;
  clientId: string | null;
  senderId: string;
  text: string;
  createdAt: string;
  status: 'pending' | 'sent' | 'failed';
  reactions?: MessageReaction[];
  /** Version of `reactions` from the server; an update with a lower one is ignored. */
  reactionsRev?: number;
};

export type ThreadState = {
  messages: ChatMessageItem[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  hasMore: boolean;
  loadingEarlier: boolean;
  myReadSeq: number;
  peerReadSeq: number;
};

const EMPTY_THREAD: ThreadState = {
  messages: [],
  status: 'idle',
  error: null,
  hasMore: false,
  loadingEarlier: false,
  myReadSeq: 0,
  peerReadSeq: 0,
};

function toMessageItem(message: ChatMessage): ChatMessageItem {
  return {
    id: message.id,
    seq: message.seq,
    clientId: message.clientId,
    senderId: message.senderId,
    text: message.text,
    createdAt: message.createdAt,
    status: 'sent',
    reactions: message.reactions,
    reactionsRev: message.reactionsRev,
  };
}

function conversationSortKey(conv: ConversationSummary): string {
  return conv.lastMessage?.createdAt ?? conv.createdAt;
}

function sortConversations(list: ConversationSummary[]): ConversationSummary[] {
  return [...list].sort((a, b) => conversationSortKey(b).localeCompare(conversationSortKey(a)));
}

function upsertConversation(
  list: ConversationSummary[],
  conversation: ConversationSummary
): ConversationSummary[] {
  const filtered = list.filter((item) => item.id !== conversation.id);
  return sortConversations([conversation, ...filtered]);
}

/**
 * Merges incoming messages with existing thread messages, deduplicating by server `id` and
 * `(senderId, clientId)` so optimistic bubbles cleanly reconcile into server messages.
 * The cached copy of a message is kept, with whichever reactions are newer.
 * Always ordered newest-first (unsent local bubbles first, then persisted by `seq DESC`).
 */
function mergeMessages(
  existing: ChatMessageItem[],
  incoming: ChatMessageItem[]
): ChatMessageItem[] {
  const byServerId = new Map<string, ChatMessageItem>();
  const byClientKey = new Map<string, ChatMessageItem>();
  const all = [...existing, ...incoming];

  // Process persisted (`sent`) messages first so they always win over `pending`/`failed`.
  const sentFirst = [
    ...all.filter((item) => item.status === 'sent'),
    ...all.filter((item) => item.status !== 'sent'),
  ];

  // Reactions are the one part of a sent message that changes after it was sent.
  const newestReactions = new Map<string, ChatMessageItem>();
  for (const item of all) {
    const known = newestReactions.get(item.id);
    if (!known || (item.reactionsRev ?? 0) > (known.reactionsRev ?? 0)) {
      newestReactions.set(item.id, item);
    }
  }

  const deduped: ChatMessageItem[] = [];
  for (const item of sentFirst) {
    if (item.status === 'sent' && byServerId.has(item.id)) {
      continue;
    }
    const clientKey = item.clientId ? `${item.senderId}:${item.clientId}` : null;
    if (clientKey && byClientKey.has(clientKey)) {
      continue;
    }
    if (item.status === 'sent') {
      byServerId.set(item.id, item);
    }
    if (clientKey) {
      byClientKey.set(clientKey, item);
    }
    const newest = newestReactions.get(item.id);
    deduped.push(
      newest && newest !== item
        ? { ...item, reactions: newest.reactions, reactionsRev: newest.reactionsRev }
        : item
    );
  }

  return deduped.sort((a, b) => {
    if (a.seq !== null && b.seq !== null) {
      return b.seq - a.seq;
    }
    if (a.seq === null && b.seq !== null) {
      return -1;
    }
    if (a.seq !== null && b.seq === null) {
      return 1;
    }
    return b.createdAt.localeCompare(a.createdAt);
  });
}

/** Leaves out deleted messages, e.g. from a page that was requested before the deletion. */
function withoutDeleted(
  messages: ChatMessageItem[],
  deleted: Record<string, true>
): ChatMessageItem[] {
  return messages.some((item) => deleted[item.id])
    ? messages.filter((item) => !deleted[item.id])
    : messages;
}

const MAX_CATCH_UP_PAGES = 5;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

type ChatState = {
  conversations: ConversationSummary[];
  conversationsStatus: 'idle' | 'loading' | 'ready' | 'error';
  conversationsError: string | null;
  deletedConversationIds: Record<string, true>;
  /** Messages deleted while the app is open, so a late page or event cannot bring them back. */
  deletedMessageIds: Record<string, true>;
  threads: Record<string, ThreadState>;

  loadConversations: (token: string) => Promise<void>;
  ensureConversation: (token: string, conversationId: string) => Promise<ConversationSummary | null>;
  markConversationDeleted: (conversationId: string) => void;
  openDirectChat: (token: string, peerUserId: string) => Promise<ConversationSummary>;
  loadMessages: (token: string, conversationId: string) => Promise<boolean>;
  loadEarlierMessages: (token: string, conversationId: string) => Promise<void>;
  syncMissedMessages: (token: string, conversationId: string) => Promise<void>;

  addOptimisticMessage: (conversationId: string, message: ChatMessageItem) => void;
  reconcileServerMessage: (
    conversationId: string,
    message: ChatMessage,
    currentUserId: string
  ) => void;
  /** Drops messages (by server id, or local id for unsent ones) from the cached thread. */
  removeMessages: (conversationId: string, messageIds: string[]) => void;
  /** Applies reactions from the server, skipping any older than what is shown. */
  applyReactions: (conversationId: string, updates: MessageReactionUpdate[]) => void;
  /** Shows a reaction before the server has confirmed it (or takes a refused one back). */
  showReactions: (
    conversationId: string,
    messageId: string,
    reactions: MessageReaction[]
  ) => void;
  markOptimisticFailed: (conversationId: string, clientId: string) => void;
  retryOptimistic: (conversationId: string, clientId: string) => void;
  applyRoomReady: (conversationId: string, myReadSeq: number, peerReadSeq: number) => void;
  applyReadUpdate: (
    conversationId: string,
    userId: string,
    readSeq: number,
    currentUserId: string
  ) => void;
  applyInboxEvent: (token: string, event: InboxServerEvent, currentUserId: string) => void;
  reset: () => void;
};

export const useChatStore = create<ChatState>((set, get) => ({
  conversations: [],
  conversationsStatus: 'idle',
  conversationsError: null,
  deletedConversationIds: {},
  deletedMessageIds: {},
  threads: {},

  loadConversations: async (token) => {
    set((state) => ({
      conversationsStatus:
        state.conversations.length > 0 ? state.conversationsStatus : 'loading',
      conversationsError: null,
    }));
    try {
      const remote = await listConversations(token);
      set((state) => {
        // D1 can lag the live inbox events by a moment: never regress a newer local snapshot.
        const local = new Map(state.conversations.map((conv) => [conv.id, conv]));
        const merged = remote.map((conv) => {
          const existing = local.get(conv.id);
          return existing && existing.syncVersion > conv.syncVersion ? existing : conv;
        });
        return {
          conversations: sortConversations(merged),
          conversationsStatus: 'ready',
          conversationsError: null,
        };
      });
    } catch (error) {
      set({
        conversationsStatus: 'error',
        conversationsError: errorMessage(error),
      });
    }
  },

  ensureConversation: async (token, conversationId) => {
    const existing = get().conversations.find((item) => item.id === conversationId);
    if (existing) {
      return existing;
    }
    try {
      const conversation = await getConversation(token, conversationId);
      set((state) => {
        const nextDeleted = { ...state.deletedConversationIds };
        delete nextDeleted[conversation.id];
        return {
          conversations: upsertConversation(state.conversations, conversation),
          deletedConversationIds: nextDeleted,
        };
      });
      return conversation;
    } catch (error) {
      if (error instanceof AuthApiError && error.status === 404) {
        get().markConversationDeleted(conversationId);
        return null;
      }
      throw error;
    }
  },

  markConversationDeleted: (conversationId) => {
    set((state) => {
      const nextThreads = { ...state.threads };
      delete nextThreads[conversationId];
      return {
        conversations: state.conversations.filter((conv) => conv.id !== conversationId),
        deletedConversationIds: {
          ...state.deletedConversationIds,
          [conversationId]: true,
        },
        threads: nextThreads,
      };
    });
  },

  openDirectChat: async (token, peerUserId) => {
    const conversation = await openDirectChatRequest(token, peerUserId);
    set((state) => {
      const nextDeleted = { ...state.deletedConversationIds };
      delete nextDeleted[conversation.id];
      return {
        conversations: upsertConversation(state.conversations, conversation),
        conversationsStatus: 'ready',
        deletedConversationIds: nextDeleted,
      };
    });
    return conversation;
  },

  loadMessages: async (token, conversationId) => {
    const current = get().threads[conversationId] ?? EMPTY_THREAD;
    set((state) => ({
      threads: {
        ...state.threads,
        [conversationId]: {
          ...current,
          status: current.messages.length > 0 ? current.status : 'loading',
          error: null,
        },
      },
    }));

    try {
      const page = await listMessages(token, conversationId, { limit: 50 });
      set((state) => {
        const latest = state.threads[conversationId] ?? EMPTY_THREAD;
        const incoming = page.messages.map(toMessageItem);

        let localMaxSeq = 0;
        let hadSentMessages = false;
        for (const msg of latest.messages) {
          if (msg.status === 'sent' && msg.seq !== null) {
            hadSentMessages = true;
            if (msg.seq > localMaxSeq) {
              localMaxSeq = msg.seq;
            }
          }
        }

        let pageMinSeq = Number.POSITIVE_INFINITY;
        for (const msg of incoming) {
          if (msg.seq !== null && msg.seq < pageMinSeq) {
            pageMinSeq = msg.seq;
          }
        }

        // If the newest page does not overlap cached history, drop stale cached sent messages
        // so revisiting a busy chat after >50 new messages never leaves an unfillable hole.
        const hasMiddleGap =
          page.hasMore &&
          hadSentMessages &&
          Number.isFinite(pageMinSeq) &&
          pageMinSeq > localMaxSeq + 1;
        const baseMessages = hasMiddleGap
          ? latest.messages.filter((item) => item.status !== 'sent')
          : latest.messages;
        const nextHasMore =
          hasMiddleGap || !hadSentMessages ? page.hasMore : latest.hasMore;

        return {
          threads: {
            ...state.threads,
            [conversationId]: {
              ...latest,
              messages: withoutDeleted(
                mergeMessages(baseMessages, incoming),
                state.deletedMessageIds
              ),
              status: 'ready',
              error: null,
              hasMore: nextHasMore,
              myReadSeq: Math.max(latest.myReadSeq, page.myReadSeq),
              peerReadSeq: Math.max(latest.peerReadSeq, page.peerReadSeq),
            },
          },
        };
      });
      return true;
    } catch (error) {
      set((state) => {
        const latest = state.threads[conversationId] ?? EMPTY_THREAD;
        return {
          threads: {
            ...state.threads,
            [conversationId]: {
              ...latest,
              status: 'error',
              error: errorMessage(error),
            },
          },
        };
      });
      return false;
    }
  },

  loadEarlierMessages: async (token, conversationId) => {
    const current = get().threads[conversationId];
    if (!current || !current.hasMore || current.loadingEarlier) {
      return;
    }

    let oldestSeq: number | null = null;
    for (const msg of current.messages) {
      if (msg.seq !== null && (oldestSeq === null || msg.seq < oldestSeq)) {
        oldestSeq = msg.seq;
      }
    }
    if (oldestSeq === null) {
      return;
    }

    set((state) => ({
      threads: {
        ...state.threads,
        [conversationId]: {
          ...(state.threads[conversationId] ?? EMPTY_THREAD),
          loadingEarlier: true,
        },
      },
    }));

    try {
      const page = await listMessages(token, conversationId, {
        beforeSeq: oldestSeq,
        limit: 50,
      });
      set((state) => {
        const latest = state.threads[conversationId] ?? EMPTY_THREAD;
        return {
          threads: {
            ...state.threads,
            [conversationId]: {
              ...latest,
              messages: withoutDeleted(
                mergeMessages(latest.messages, page.messages.map(toMessageItem)),
                state.deletedMessageIds
              ),
              hasMore: page.hasMore,
              loadingEarlier: false,
            },
          },
        };
      });
    } catch {
      set((state) => {
        const latest = state.threads[conversationId] ?? EMPTY_THREAD;
        return {
          threads: {
            ...state.threads,
            [conversationId]: {
              ...latest,
              loadingEarlier: false,
            },
          },
        };
      });
    }
  },

  syncMissedMessages: async (token, conversationId) => {
    const current = get().threads[conversationId];
    if (!current) {
      await get().loadMessages(token, conversationId);
      return;
    }

    let maxSeq = 0;
    for (const msg of current.messages) {
      if (msg.seq !== null && msg.seq > maxSeq) {
        maxSeq = msg.seq;
      }
    }

    if (maxSeq === 0) {
      await get().loadMessages(token, conversationId);
      return;
    }

    let cursor = maxSeq;
    for (let pageIndex = 0; pageIndex < MAX_CATCH_UP_PAGES; pageIndex += 1) {
      try {
        const page = await listMessages(token, conversationId, {
          afterSeq: cursor,
          limit: 100,
        });
        set((state) => {
          const latest = state.threads[conversationId] ?? EMPTY_THREAD;
          return {
            threads: {
              ...state.threads,
              [conversationId]: {
                ...latest,
                messages: withoutDeleted(
                mergeMessages(latest.messages, page.messages.map(toMessageItem)),
                state.deletedMessageIds
              ),
                status: 'ready',
                myReadSeq: Math.max(latest.myReadSeq, page.myReadSeq),
                peerReadSeq: Math.max(latest.peerReadSeq, page.peerReadSeq),
              },
            },
          };
        });
        if (!page.hasMore || page.messages.length === 0) {
          return;
        }
        const highest = page.messages.reduce((max, item) => Math.max(max, item.seq), cursor);
        if (highest <= cursor) {
          return;
        }
        cursor = highest;
      } catch {
        return;
      }
    }

    // The gap is too large to page through: drop the stale cached history and start again from
    // the newest page so the thread never has a hole in the middle (older pages load on demand).
    try {
      const page = await listMessages(token, conversationId, { limit: 50 });
      set((state) => {
        const latest = state.threads[conversationId] ?? EMPTY_THREAD;
        const unsent = latest.messages.filter((item) => item.status !== 'sent');
        return {
          threads: {
            ...state.threads,
            [conversationId]: {
              ...latest,
              messages: withoutDeleted(
                mergeMessages(unsent, page.messages.map(toMessageItem)),
                state.deletedMessageIds
              ),
              status: 'ready',
              hasMore: page.hasMore,
              myReadSeq: Math.max(latest.myReadSeq, page.myReadSeq),
              peerReadSeq: Math.max(latest.peerReadSeq, page.peerReadSeq),
            },
          },
        };
      });
    } catch {
      // Keep what we have; the next reconnect retries the catch-up.
    }
  },

  addOptimisticMessage: (conversationId, message) => {
    set((state) => {
      const current = state.threads[conversationId] ?? {
        ...EMPTY_THREAD,
        status: 'ready',
      };
      return {
        threads: {
          ...state.threads,
          [conversationId]: {
            ...current,
            messages: mergeMessages(current.messages, [message]),
          },
        },
      };
    });
  },

  reconcileServerMessage: (conversationId, message, currentUserId) => {
    set((state) => {
      if (state.deletedMessageIds[message.id]) {
        return state;
      }
      const current = state.threads[conversationId] ?? {
        ...EMPTY_THREAD,
        status: 'ready',
      };
      const isMine = message.senderId === currentUserId;
      const nextThread: ThreadState = {
        ...current,
        status: 'ready',
        messages: mergeMessages(current.messages, [toMessageItem(message)]),
        myReadSeq: isMine ? Math.max(current.myReadSeq, message.seq) : current.myReadSeq,
      };

      const nextConversations = state.conversations.map((conv) => {
        if (conv.id !== conversationId) {
          return conv;
        }
        if (conv.lastMessage && conv.lastMessage.seq > message.seq) {
          return conv;
        }
        return {
          ...conv,
          lastMessage: {
            id: message.id,
            seq: message.seq,
            text: message.text.slice(0, 200),
            senderId: message.senderId,
            createdAt: message.createdAt,
          },
          myReadSeq: isMine ? Math.max(conv.myReadSeq, message.seq) : conv.myReadSeq,
          updatedAt: message.createdAt,
        };
      });

      return {
        conversations: sortConversations(nextConversations),
        threads: {
          ...state.threads,
          [conversationId]: nextThread,
        },
      };
    });
  },

  removeMessages: (conversationId, messageIds) => {
    if (messageIds.length === 0) {
      return;
    }
    set((state) => {
      const deletedMessageIds = { ...state.deletedMessageIds };
      for (const id of messageIds) {
        deletedMessageIds[id] = true;
      }
      const current = state.threads[conversationId];
      return {
        deletedMessageIds,
        threads: current
          ? {
              ...state.threads,
              [conversationId]: {
                ...current,
                messages: withoutDeleted(current.messages, deletedMessageIds),
              },
            }
          : state.threads,
      };
    });
  },

  applyReactions: (conversationId, updates) => {
    set((state) => {
      const current = state.threads[conversationId];
      if (!current || updates.length === 0) {
        return state;
      }
      const byId = new Map(updates.map((update) => [update.messageId, update]));
      return {
        threads: {
          ...state.threads,
          [conversationId]: {
            ...current,
            messages: current.messages.map((item) => {
              const update = byId.get(item.id);
              // The same version is applied too: it replaces a reaction only shown locally.
              return update && update.reactionsRev >= (item.reactionsRev ?? 0)
                ? { ...item, reactions: update.reactions, reactionsRev: update.reactionsRev }
                : item;
            }),
          },
        },
      };
    });
  },

  showReactions: (conversationId, messageId, reactions) => {
    set((state) => {
      const current = state.threads[conversationId];
      if (!current) {
        return state;
      }
      return {
        threads: {
          ...state.threads,
          [conversationId]: {
            ...current,
            messages: current.messages.map((item) =>
              item.id === messageId ? { ...item, reactions } : item
            ),
          },
        },
      };
    });
  },

  markOptimisticFailed: (conversationId, clientId) => {
    set((state) => {
      const current = state.threads[conversationId];
      if (!current) {
        return state;
      }
      return {
        threads: {
          ...state.threads,
          [conversationId]: {
            ...current,
            messages: current.messages.map((item) =>
              item.clientId === clientId && item.status === 'pending'
                ? { ...item, status: 'failed' }
                : item
            ),
          },
        },
      };
    });
  },

  retryOptimistic: (conversationId, clientId) => {
    set((state) => {
      const current = state.threads[conversationId];
      if (!current) {
        return state;
      }
      return {
        threads: {
          ...state.threads,
          [conversationId]: {
            ...current,
            messages: current.messages.map((item) =>
              item.clientId === clientId && item.status === 'failed'
                ? { ...item, status: 'pending' }
                : item
            ),
          },
        },
      };
    });
  },

  applyRoomReady: (conversationId, myReadSeq, peerReadSeq) => {
    set((state) => {
      const current = state.threads[conversationId] ?? EMPTY_THREAD;
      return {
        threads: {
          ...state.threads,
          [conversationId]: {
            ...current,
            myReadSeq: Math.max(current.myReadSeq, myReadSeq),
            peerReadSeq: Math.max(current.peerReadSeq, peerReadSeq),
          },
        },
      };
    });
  },

  applyReadUpdate: (conversationId, userId, readSeq, currentUserId) => {
    set((state) => {
      const isMine = userId === currentUserId;
      const current = state.threads[conversationId];
      const nextThreads = current
        ? {
            ...state.threads,
            [conversationId]: {
              ...current,
              myReadSeq: isMine ? Math.max(current.myReadSeq, readSeq) : current.myReadSeq,
              peerReadSeq: !isMine ? Math.max(current.peerReadSeq, readSeq) : current.peerReadSeq,
            },
          }
        : state.threads;

      const nextConversations = state.conversations.map((conv) => {
        if (conv.id !== conversationId) {
          return conv;
        }
        return {
          ...conv,
          myReadSeq: isMine ? Math.max(conv.myReadSeq, readSeq) : conv.myReadSeq,
          peerReadSeq: !isMine ? Math.max(conv.peerReadSeq, readSeq) : conv.peerReadSeq,
          unreadCount:
            isMine && conv.lastMessage && readSeq >= conv.lastMessage.seq ? 0 : conv.unreadCount,
        };
      });

      return {
        conversations: nextConversations,
        threads: nextThreads,
      };
    });
  },

  applyInboxEvent: (token, event, currentUserId) => {
    if (event.type === 'inbox.ready') {
      return;
    }

    if (event.type === 'conversation.deleted') {
      get().markConversationDeleted(event.conversationId);
      return;
    }

    // `conversation.updated` and `conversation.read` both carry the full per-user state with a
    // monotonic version, so events delivered out of order can never regress newer state.
    const exists = get().conversations.some((conv) => conv.id === event.conversationId);
    if (!exists) {
      // Brand-new conversation started by another user: fetch the full summary (with peer info).
      void get()
        .ensureConversation(token, event.conversationId)
        .catch(() => undefined);
      return;
    }

    set((state) => {
      const nextConversations = state.conversations.map((conv) => {
        if (conv.id !== event.conversationId || event.version <= conv.syncVersion) {
          return conv;
        }
        return {
          ...conv,
          // Null once every message in the chat has been deleted.
          lastMessage: event.lastMessage,
          unreadCount: event.unreadCount,
          myReadSeq: Math.max(conv.myReadSeq, event.myReadSeq),
          peerReadSeq: Math.max(conv.peerReadSeq, event.peerReadSeq),
          syncVersion: event.version,
          updatedAt: event.type === 'conversation.updated' ? event.updatedAt : conv.updatedAt,
        };
      });

      const currentThread = state.threads[event.conversationId];
      const nextThreads = currentThread
        ? {
            ...state.threads,
            [event.conversationId]: {
              ...currentThread,
              myReadSeq: Math.max(currentThread.myReadSeq, event.myReadSeq),
              peerReadSeq: Math.max(currentThread.peerReadSeq, event.peerReadSeq),
            },
          }
        : state.threads;

      return {
        conversations: sortConversations(nextConversations),
        threads: nextThreads,
      };
    });
  },

  reset: () =>
    set({
      conversations: [],
      conversationsStatus: 'idle',
      conversationsError: null,
      deletedConversationIds: {},
      deletedMessageIds: {},
      threads: {},
    }),
}));
