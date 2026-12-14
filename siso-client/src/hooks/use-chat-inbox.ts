import { useEffect } from 'react';

import { useSession } from '@/context/session';
import {
  buildWebSocketUrl,
  type InboxServerEvent,
  requestWsTicket,
} from '@/lib/chat-api';
import { ReconnectingChatSocket } from '@/lib/chat-socket';
import { useChatStore } from '@/store/chat-store';

/**
 * Maintains the live per-user `UserInbox` Durable Object WebSocket while signed in so
 * new conversations, message previews, unread counts, and read receipts update in realtime
 * across every tab and device.
 */
export function useChatInbox() {
  const { session, user } = useSession();
  const userId = user?.id ?? null;

  useEffect(() => {
    if (!session || !userId) {
      return;
    }

    const store = useChatStore.getState();
    void store.loadConversations(session);

    const socket = new ReconnectingChatSocket<InboxServerEvent>({
      getUrl: async () => {
        const { ticket } = await requestWsTicket(session, { scope: 'inbox' });
        return buildWebSocketUrl(`/api/v1/chats/ws?ticket=${encodeURIComponent(ticket)}`);
      },
      onOpen: (isReconnect) => {
        if (isReconnect) {
          void useChatStore.getState().loadConversations(session);
        }
      },
      onEvent: (event) => {
        useChatStore.getState().applyInboxEvent(session, event, userId);
      },
    });

    return () => {
      socket.close();
    };
  }, [session, userId]);
}
