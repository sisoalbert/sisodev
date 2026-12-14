import { create } from 'zustand';

import {
  type ChatMessage,
  type ConversationSummary,
  getConversation,
  type InboxServerEvent,
  listConversations,
  listMessages,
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
    deduped.push(item);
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

type ChatState = {
  conversations: ConversationSummary[];
  conversationsStatus: 'idle' | 'loading' | 'ready' | 'error';
  conversationsError: string | null;
  threads: Record<string, ThreadState>;

  loadConversations: (token: string) => Promise<void>;
  ensureConversation: (token: string, conversationId: string) => Promise<ConversationSummary | null>;
  openDirectChat: (token: string, peerUserId: string) => Promise<ConversationSummary>;
  loadMessages: (token: string, conversationId: string) => Promise<void>;
  loadEarlierMessages: (token: string, conversationId: string) => Promise<void>;
  syncMissedMessages: (token: string, conversationId: string) => Promise<void>;

  addOptimisticMessage: (conversationId: string, message: ChatMessageItem) => void;
  reconcileServerMessage: (
    conversationId: string,
    message: ChatMessage,
    currentUserId: string
  ) => void;
  markOptimisticFailed: (conversationId: string, clientId: string) => void;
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
  threads: {},

  loadConversations: async (token) => {
    set((state) => ({
      conversationsStatus:
        state.conversations.length > 0 ? state.conversationsStatus : 'loading',
      conversationsError: null,
    }));
    try {
      const conversations = await listConversations(token);
      set({
        conversations: sortConversations(conversations),
        conversationsStatus: 'ready',
        conversationsError: null,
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
      set((state) => ({
        conversations: upsertConversation(state.conversations, conversation),
      }));
      return conversation;
    } catch {
      return null;
    }
  },

  openDirectChat: async (token, peerUserId) => {
    const conversation = await openDirectChatRequest(token, peerUserId);
    set((state) => ({
      conversations: upsertConversation(state.conversations, conversation),
      conversationsStatus: 'ready',
    }));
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
        return {
          threads: {
            ...state.threads,
            [conversationId]: {
              ...latest,
              messages: mergeMessages(latest.messages, page.messages.map(toMessageItem)),
              status: 'ready',
              error: null,
              hasMore: page.hasMore,
              myReadSeq: Math.max(latest.myReadSeq, page.myReadSeq),
              peerReadSeq: Math.max(latest.peerReadSeq, page.peerReadSeq),
            },
          },
        };
      });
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
              messages: mergeMessages(latest.messages, page.messages.map(toMessageItem)),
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
    for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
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
                messages: mergeMessages(latest.messages, page.messages.map(toMessageItem)),
                status: 'ready',
                myReadSeq: Math.max(latest.myReadSeq, page.myReadSeq),
                peerReadSeq: Math.max(latest.peerReadSeq, page.peerReadSeq),
              },
            },
          };
        });
        if (!page.hasMore || page.messages.length === 0) {
          break;
        }
        const highest = page.messages.reduce((max, item) => Math.max(max, item.seq), cursor);
        if (highest <= cursor) {
          break;
        }
        cursor = highest;
      } catch {
        break;
      }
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
      set((state) => {
        const nextThreads = { ...state.threads };
        delete nextThreads[event.conversationId];
        return {
          conversations: state.conversations.filter((conv) => conv.id !== event.conversationId),
          threads: nextThreads,
        };
      });
      return;
    }

    if (event.type === 'conversation.read') {
      const isMine = event.userId === currentUserId;
      set((state) => {
        const nextConversations = state.conversations.map((conv) => {
          if (conv.id !== event.conversationId) {
            return conv;
          }
          return {
            ...conv,
            myReadSeq: isMine ? Math.max(conv.myReadSeq, event.readSeq) : conv.myReadSeq,
            peerReadSeq: !isMine ? Math.max(conv.peerReadSeq, event.readSeq) : conv.peerReadSeq,
            unreadCount:
              isMine && event.unreadCount !== undefined ? event.unreadCount : conv.unreadCount,
          };
        });

        const currentThread = state.threads[event.conversationId];
        const nextThreads = currentThread
          ? {
              ...state.threads,
              [event.conversationId]: {
                ...currentThread,
                myReadSeq: isMine
                  ? Math.max(currentThread.myReadSeq, event.readSeq)
                  : currentThread.myReadSeq,
                peerReadSeq: !isMine
                  ? Math.max(currentThread.peerReadSeq, event.readSeq)
                  : currentThread.peerReadSeq,
              },
            }
          : state.threads;

        return {
          conversations: nextConversations,
          threads: nextThreads,
        };
      });
      return;
    }

    if (event.type === 'conversation.updated') {
      const exists = get().conversations.some((conv) => conv.id === event.conversationId);
      if (!exists) {
        // Brand-new conversation started by another user: fetch full summary (with peer info).
        void get().ensureConversation(token, event.conversationId);
        return;
      }

      set((state) => {
        const updated = state.conversations.map((conv) => {
          if (conv.id !== event.conversationId) {
            return conv;
          }
          return {
            ...conv,
            lastMessage: event.lastMessage,
            unreadCount: event.unreadCount,
            myReadSeq: Math.max(conv.myReadSeq, event.myReadSeq),
            peerReadSeq: Math.max(conv.peerReadSeq, event.peerReadSeq),
            updatedAt: event.updatedAt,
          };
        });
        return {
          conversations: sortConversations(updated),
        };
      });
    }
  },

  reset: () =>
    set({
      conversations: [],
      conversationsStatus: 'idle',
      conversationsError: null,
      threads: {},
    }),
}));
