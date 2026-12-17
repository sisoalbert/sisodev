import { create } from 'zustand';

import {
  type AppNotification,
  clearNotifications,
  deleteNotification,
  fetchUnreadCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '@/lib/notifications-api';

type Status = 'idle' | 'loading' | 'ready' | 'error';

type NotificationsState = {
  notifications: AppNotification[];
  unreadCount: number;
  nextCursor: string | null;
  status: Status;
  loadingMore: boolean;
  error: string | null;
  /** Loads (or reloads) the first page and the unread count. */
  load: (token: string) => Promise<void>;
  loadMore: (token: string) => Promise<void>;
  refreshUnread: (token: string) => Promise<void>;
  markRead: (token: string, id: string) => Promise<void>;
  markAllRead: (token: string) => Promise<void>;
  remove: (token: string, id: string) => Promise<void>;
  clear: (token: string) => Promise<void>;
  reset: () => void;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

export const useNotificationsStore = create<NotificationsState>((set, get) => ({
  notifications: [],
  unreadCount: 0,
  nextCursor: null,
  status: 'idle',
  loadingMore: false,
  error: null,

  load: async (token) => {
    set((state) => ({
      status: state.notifications.length > 0 ? state.status : 'loading',
      error: null,
    }));
    try {
      const page = await listNotifications(token);
      set({
        notifications: page.notifications,
        unreadCount: page.unreadCount,
        nextCursor: page.nextCursor,
        status: 'ready',
        error: null,
      });
    } catch (error) {
      set({ status: 'error', error: errorMessage(error) });
    }
  },

  loadMore: async (token) => {
    const { nextCursor, loadingMore } = get();
    if (!nextCursor || loadingMore) return;
    set({ loadingMore: true });
    try {
      const page = await listNotifications(token, nextCursor);
      set((state) => {
        const seen = new Set(state.notifications.map((n) => n.id));
        return {
          notifications: [
            ...state.notifications,
            ...page.notifications.filter((n) => !seen.has(n.id)),
          ],
          unreadCount: page.unreadCount,
          nextCursor: page.nextCursor,
          loadingMore: false,
        };
      });
    } catch (error) {
      set({ loadingMore: false, error: errorMessage(error) });
    }
  },

  refreshUnread: async (token) => {
    try {
      set({ unreadCount: await fetchUnreadCount(token) });
    } catch {
      // The badge is a hint; keep the last known count when offline.
    }
  },

  markRead: async (token, id) => {
    const existing = get().notifications.find((n) => n.id === id);
    if (existing?.readAt) return;
    const readAt = new Date().toISOString();
    // Optimistic: the row turns read at once.
    set((state) => ({
      notifications: state.notifications.map((n) => (n.id === id ? { ...n, readAt } : n)),
      unreadCount: existing ? Math.max(0, state.unreadCount - 1) : state.unreadCount,
    }));
    try {
      const result = await markNotificationRead(token, id);
      set((state) => ({
        notifications: state.notifications.map((n) => (n.id === id ? result.notification : n)),
        unreadCount: result.unreadCount,
      }));
    } catch {
      void get().refreshUnread(token);
    }
  },

  markAllRead: async (token) => {
    const readAt = new Date().toISOString();
    const previous = get();
    set((state) => ({
      notifications: state.notifications.map((n) => (n.readAt ? n : { ...n, readAt })),
      unreadCount: 0,
    }));
    try {
      await markAllNotificationsRead(token);
    } catch (error) {
      set({ notifications: previous.notifications, unreadCount: previous.unreadCount });
      throw error;
    }
  },

  remove: async (token, id) => {
    await deleteNotification(token, id);
    set((state) => {
      const removed = state.notifications.find((n) => n.id === id);
      return {
        notifications: state.notifications.filter((n) => n.id !== id),
        unreadCount:
          removed && !removed.readAt ? Math.max(0, state.unreadCount - 1) : state.unreadCount,
      };
    });
  },

  clear: async (token) => {
    await clearNotifications(token);
    set({ notifications: [], unreadCount: 0, nextCursor: null, status: 'ready' });
  },

  reset: () =>
    set({
      notifications: [],
      unreadCount: 0,
      nextCursor: null,
      status: 'idle',
      loadingMore: false,
      error: null,
    }),
}));
