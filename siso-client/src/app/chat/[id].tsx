import { Chat, type IMessage } from '@kesha-antonov/react-native-chat';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AvatarBadge } from '@/components/avatar-badge';
import { Icon } from '@/components/icon';
import { DANGER, Pill, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import {
  buildWebSocketUrl,
  generateClientId,
  markConversationRead,
  requestWsTicket,
  type RoomServerEvent,
  sendMessageHttp,
} from '@/lib/chat-api';
import { ReconnectingChatSocket, type SocketConnectionState } from '@/lib/chat-socket';
import { type ChatMessageItem, useChatStore } from '@/store/chat-store';

export default function ChatDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = typeof id === 'string' ? id : '';
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const { session, user } = useSession();
  const currentUserId = user?.id ?? null;
  const currentUsername = user?.username ?? null;
  const currentAvatarUrl = user?.avatarUrl ?? null;

  const conversation = useChatStore((state) =>
    state.conversations.find((item) => item.id === conversationId)
  );
  const thread = useChatStore((state) => state.threads[conversationId]);
  const ensureConversation = useChatStore((state) => state.ensureConversation);
  const loadMessages = useChatStore((state) => state.loadMessages);
  const loadEarlierMessages = useChatStore((state) => state.loadEarlierMessages);

  const [socketState, setSocketState] = useState<SocketConnectionState>('connecting');
  const [sendError, setSendError] = useState<string | null>(null);
  const [firstUnreadMessageId, setFirstUnreadMessageId] = useState<string | null>(null);
  const [missingConversation, setMissingConversation] = useState(false);

  const socketRef = useRef<ReconnectingChatSocket<RoomServerEvent> | null>(null);
  const lastReadSentRef = useRef(0);
  const initialUnreadCapturedRef = useRef(false);

  // Load conversation metadata and initial message page.
  useEffect(() => {
    if (!session || !conversationId) {
      return;
    }

    lastReadSentRef.current = 0;
    initialUnreadCapturedRef.current = false;

    let cancelled = false;
    void ensureConversation(session, conversationId).then((loaded) => {
      if (!cancelled && !loaded) {
        setMissingConversation(true);
      }
    });
    void loadMessages(session, conversationId);

    return () => {
      cancelled = true;
    };
  }, [session, conversationId, ensureConversation, loadMessages]);

  // Connect live ChatRoom Durable Object WebSocket.
  useEffect(() => {
    if (!session || !currentUserId || !conversationId) {
      return;
    }

    const socket = new ReconnectingChatSocket<RoomServerEvent>({
      getUrl: async () => {
        const { ticket } = await requestWsTicket(session, {
          scope: 'room',
          conversationId,
        });
        return buildWebSocketUrl(
          `/api/v1/chats/${encodeURIComponent(conversationId)}/ws?ticket=${encodeURIComponent(ticket)}`
        );
      },
      onStateChange: (nextState) => {
        setSocketState(nextState);
      },
      onEvent: (event) => {
        const store = useChatStore.getState();

        if (event.type === 'room.ready') {
          store.applyRoomReady(conversationId, event.myReadSeq, event.peerReadSeq);

          const currentMessages = store.threads[conversationId]?.messages ?? [];
          const localMaxSeq = currentMessages.reduce(
            (max, item) => (item.seq !== null && item.seq > max ? item.seq : max),
            0
          );
          if (event.lastSeq > localMaxSeq) {
            void store.syncMissedMessages(session, conversationId);
          }
          return;
        }

        if (event.type === 'message.created') {
          setSendError(null);
          store.reconcileServerMessage(conversationId, event.message, currentUserId);
          return;
        }

        if (event.type === 'read.updated') {
          store.applyReadUpdate(conversationId, event.userId, event.readSeq, currentUserId);
          return;
        }

        if (event.type === 'error') {
          if (event.clientId) {
            store.markOptimisticFailed(conversationId, event.clientId);
          }
          setSendError(event.message);
        }
      },
    });

    socketRef.current = socket;

    return () => {
      if (socketRef.current === socket) {
        socketRef.current = null;
      }
      socket.close();
    };
  }, [session, currentUserId, conversationId]);

  // Capture the first unread incoming message once when the thread opens so the divider stays fixed.
  useEffect(() => {
    if (
      initialUnreadCapturedRef.current ||
      !currentUserId ||
      !thread ||
      thread.status !== 'ready'
    ) {
      return;
    }
    initialUnreadCapturedRef.current = true;

    let oldestUnreadId: string | null = null;
    let oldestUnreadSeq = Number.POSITIVE_INFINITY;
    for (const msg of thread.messages) {
      if (
        msg.senderId !== currentUserId &&
        msg.seq !== null &&
        msg.seq > thread.myReadSeq &&
        msg.seq < oldestUnreadSeq
      ) {
        oldestUnreadSeq = msg.seq;
        oldestUnreadId = msg.id;
      }
    }
    setFirstUnreadMessageId(oldestUnreadId);
  }, [thread, currentUserId]);

  // Automatically mark incoming peer messages as read while viewing this chat.
  useEffect(() => {
    if (!session || !currentUserId || !conversationId || !thread) {
      return;
    }

    let highestPeerSeq = 0;
    for (const msg of thread.messages) {
      if (msg.senderId !== currentUserId && msg.seq !== null && msg.seq > highestPeerSeq) {
        highestPeerSeq = msg.seq;
      }
    }

    const floor = Math.max(thread.myReadSeq, lastReadSentRef.current);
    if (highestPeerSeq <= floor) {
      return;
    }

    lastReadSentRef.current = highestPeerSeq;
    const sentOverWs = socketRef.current?.sendJson({
      type: 'read.mark',
      readSeq: highestPeerSeq,
    });

    if (!sentOverWs) {
      void markConversationRead(session, conversationId, highestPeerSeq)
        .then((res) => {
          useChatStore
            .getState()
            .applyReadUpdate(conversationId, currentUserId, res.readSeq, currentUserId);
        })
        .catch(() => {
          lastReadSentRef.current = thread.myReadSeq;
        });
    }
  }, [session, currentUserId, conversationId, thread]);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  const dispatchMessage = useCallback(
    async (text: string, clientId: string) => {
      if (!session || !currentUserId || !conversationId) {
        return;
      }

      setSendError(null);
      const sentOverWs = socketRef.current?.sendJson({
        type: 'message.send',
        text,
        clientId,
      });

      if (sentOverWs) {
        return;
      }

      try {
        const res = await sendMessageHttp(session, conversationId, { text, clientId });
        useChatStore.getState().reconcileServerMessage(conversationId, res.message, currentUserId);
      } catch (err) {
        useChatStore.getState().markOptimisticFailed(conversationId, clientId);
        setSendError(err instanceof Error ? err.message : 'Could not send message.');
      }
    },
    [session, currentUserId, conversationId]
  );

  const handleSend = useCallback(
    (newMessages: IMessage[] = []) => {
      if (!currentUserId || !conversationId) {
        return;
      }

      for (const incoming of newMessages) {
        const trimmed = incoming.text.trim();
        if (!trimmed) continue;

        const clientId = generateClientId();
        const optimistic: ChatMessageItem = {
          id: clientId,
          seq: null,
          clientId,
          senderId: currentUserId,
          text: trimmed,
          createdAt: new Date().toISOString(),
          status: 'pending',
        };

        useChatStore.getState().addOptimisticMessage(conversationId, optimistic);
        void dispatchMessage(trimmed, clientId);
      }
    },
    [currentUserId, conversationId, dispatchMessage]
  );

  const handleRetryMessage = useCallback(
    (failed: IMessage) => {
      if (!currentUserId || !conversationId) {
        return;
      }
      const existing = useChatStore
        .getState()
        .threads[conversationId]?.messages.find((item) => item.id === String(failed._id));
      const clientId = existing?.clientId ?? String(failed._id);
      const text = (existing?.text ?? failed.text).trim();
      if (!text) return;

      useChatStore.getState().addOptimisticMessage(conversationId, {
        id: clientId,
        seq: null,
        clientId,
        senderId: currentUserId,
        text,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        status: 'pending',
      });
      void dispatchMessage(text, clientId);
    },
    [currentUserId, conversationId, dispatchMessage]
  );

  const peerUsername = conversation?.peer.username ?? null;
  const peerAvatarUrl = conversation?.peer.avatarUrl ?? null;
  const peerReadSeq = thread?.peerReadSeq ?? conversation?.peerReadSeq ?? 0;

  const chatMessages = useMemo<IMessage[]>(() => {
    const items = thread?.messages ?? [];
    const myName = currentUsername ? `@${currentUsername}` : 'You';
    const peerName = peerUsername ? `@${peerUsername}` : 'Chat';

    return items.map((msg) => {
      const isMine = msg.senderId === currentUserId;
      const isRead = isMine && msg.status === 'sent' && msg.seq !== null && msg.seq <= peerReadSeq;
      return {
        _id: msg.id,
        text: msg.text,
        createdAt: new Date(msg.createdAt),
        user: {
          _id: msg.senderId,
          name: isMine ? myName : peerName,
          avatar: isMine ? (currentAvatarUrl ?? undefined) : (peerAvatarUrl ?? undefined),
        },
        pending: msg.status === 'pending',
        isFailed: msg.status === 'failed',
        sent: isMine && msg.status === 'sent',
        received: isRead,
      };
    });
  }, [
    thread?.messages,
    currentUserId,
    currentUsername,
    currentAvatarUrl,
    peerUsername,
    peerAvatarUrl,
    peerReadSeq,
  ]);

  const handleLoadEarlier = useCallback(() => {
    if (session && conversationId) {
      void loadEarlierMessages(session, conversationId);
    }
  }, [session, conversationId, loadEarlierMessages]);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <View
        style={[
          styles.container,
          contentWidth !== undefined && { width: contentWidth },
        ]}>
        <View
          style={[
            styles.header,
            {
              paddingTop: Math.max(insets.top, Spacing.three),
              borderBottomColor: theme.backgroundSelected,
            },
          ]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={handleBack}
            hitSlop={8}
            style={({ pressed }) => [
              styles.backButton,
              { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
              pressed && styles.pressed,
            ]}>
            <Icon name="arrow-left" size={20} color={theme.text} />
          </Pressable>

          <View style={styles.titleGroup}>
            <AvatarBadge
              username={peerUsername}
              imageUrl={peerAvatarUrl}
              size={40}
            />
            <View style={styles.titleText}>
              <ThemedText numberOfLines={1} style={styles.peerTitle}>
                {peerUsername ? `@${peerUsername}` : 'Direct chat'}
              </ThemedText>
              {socketState === 'reconnecting' ? (
                <ThemedText type="small" themeColor="textSecondary">
                  Reconnecting…
                </ThemedText>
              ) : socketState === 'connecting' ? (
                <ThemedText type="small" themeColor="textSecondary">
                  Connecting…
                </ThemedText>
              ) : null}
            </View>
            {socketState === 'reconnecting' ? (
              <Pill label="OFFLINE" color={TINTS.amber} />
            ) : null}
          </View>
        </View>

        {sendError ? (
          <View style={[styles.banner, { borderBottomColor: theme.backgroundSelected }]}>
            <ThemedText type="small" accessibilityRole="alert" style={styles.errorText}>
              {sendError}
            </ThemedText>
          </View>
        ) : null}

        {missingConversation ? (
          <View style={styles.missingContainer}>
            <ThemedText style={styles.missingTitle}>Conversation unavailable</ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.missingBody}>
              This chat may have been deleted or you no longer have access to it.
            </ThemedText>
            <Pressable
              accessibilityRole="button"
              onPress={handleBack}
              style={({ pressed }) => [
                styles.missingButton,
                { backgroundColor: theme.text },
                pressed && styles.pressed,
              ]}>
              <ThemedText style={{ color: theme.background, fontWeight: '600' }}>
                Back to messages
              </ThemedText>
            </Pressable>
          </View>
        ) : (
          <View style={styles.chatContainer}>
            <Chat
              messages={chatMessages}
              onSend={handleSend}
              onRetryMessage={handleRetryMessage}
              user={{
                _id: user?.id ?? 'me',
                name: user?.username ? `@${user.username}` : 'You',
                avatar: user?.avatarUrl ?? undefined,
              }}
              isGroupChat={false}
              colorScheme={colorScheme}
              isLoading={thread?.status === 'loading' && chatMessages.length === 0}
              firstUnreadMessageId={firstUnreadMessageId}
              bottomInset={insets.bottom}
              attachments={false}
              audioRecording={false}
              videoRecording={false}
              loadEarlierMessagesProps={{
                isAvailable: thread?.hasMore ?? false,
                isLoading: thread?.loadingEarlier ?? false,
                onPress: handleLoadEarlier,
              }}
            />
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  container: {
    flex: 1,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.7,
  },
  titleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  titleText: {
    flex: 1,
    gap: 1,
  },
  peerTitle: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '700',
  },
  banner: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  errorText: {
    color: DANGER,
  },
  missingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
    gap: Spacing.two,
  },
  missingTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  missingBody: {
    textAlign: 'center',
  },
  missingButton: {
    marginTop: Spacing.two,
    height: 44,
    paddingHorizontal: Spacing.four,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatContainer: {
    flex: 1,
  },
});
