import {
  Bubble,
  Chat,
  type IMessage,
  type MessageAudioProps,
  type MessageMenuItem,
  toggleReaction,
} from '@kesha-antonov/react-native-chat';
import { router, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentAvatar } from '@/components/agent-avatar';
import { AvatarBadge } from '@/components/avatar-badge';
import { DeleteMessageDialog } from '@/components/delete-message-dialog';
import { Icon } from '@/components/icon';
import { Pressable } from '@/components/pressable';
import { DANGER, Pill, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { VoiceNote } from '@/components/voice-note';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useChatComposer } from '@/hooks/use-chat-composer';
import { useContentWidth } from '@/hooks/use-content-width';
import { useScreenActive } from '@/hooks/use-screen-active';
import { useTheme } from '@/hooks/use-theme';
import { AuthApiError } from '@/lib/auth-api';
import {
  buildWebSocketUrl,
  deleteMessage,
  fetchVoiceRecording,
  generateClientId,
  markConversationRead,
  MAX_VOICE_SECONDS,
  type MessageLink,
  requestWsTicket,
  type RoomServerEvent,
  sendMessageHttp,
  sendVoiceMessage,
  setMessageReaction,
  VOICE_MESSAGE_TEXT,
} from '@/lib/chat-api';
import { playChatSound, preloadChatSounds, restoreChatAudioMode } from '@/lib/chat-sounds';
import { ReconnectingChatSocket, type SocketConnectionState } from '@/lib/chat-socket';
import { copyTextToClipboard } from '@/lib/clipboard';
import { haptic, hapticIncoming } from '@/lib/haptics';
import { agentMessageTextProps, withLinkTitles } from '@/lib/message-links';
import { canShareText, shareText } from '@/lib/share';
import {
  discardRecording,
  rememberVoiceFile,
  saveVoiceFile,
  voiceFileUri,
} from '@/lib/voice-files';
import { stopVoice } from '@/lib/voice-player';
import { type ChatMessageItem, useChatStore, voiceFileKey } from '@/store/chat-store';

// A message sent over the socket that is not acknowledged in this time is marked as failed.
const ACK_TIMEOUT_MS = 15_000;

// Chat canvas color, passed to the Chat theme and reused by the header and screen so they match.
const CHAT_BACKGROUND = { light: '#F4F5F7', dark: '#0F1115' } as const;

// The size the chat library draws a reactor's avatar at.
const REACTION_AVATAR_SIZE = 20;

const CHAT_REPLY = { isEnabled: false } as const;

/** What our bubble needs on top of the library's message. */
type ChatIMessage = IMessage & {
  voice?: ChatMessageItem;
  links?: MessageLink[];
  /** Written by an AI agent, which formats with light Markdown. */
  fromAgent?: boolean;
};

/** The library's bubble; an agent's message gets its formatting and links to notes and reminders. */
function renderBubble(props: ComponentProps<typeof Bubble>) {
  const message = props.currentMessage as ChatIMessage;
  return message.fromAgent && message.text ? (
    <Bubble
      {...props}
      messageTextProps={{
        ...props.messageTextProps,
        ...agentMessageTextProps(message, message.links),
      }}
    />
  ) : (
    <Bubble {...props} />
  );
}

function renderCopyIcon({ color, size }: { color: string; size: number }) {
  return (
    <SymbolView
      name={{ ios: 'doc.on.doc', android: 'content_copy', web: 'content_copy' }}
      size={size}
      tintColor={color}
      weight="regular"
      style={styles.menuIcon}
    />
  );
}

function renderShareIcon({ color, size }: { color: string; size: number }) {
  return (
    <SymbolView
      name={{ ios: 'square.and.arrow.up', android: 'share', web: 'share' }}
      size={size}
      tintColor={color}
      weight="regular"
      style={styles.menuIcon}
    />
  );
}

function renderRetryIcon({ color, size }: { color: string; size: number }) {
  return (
    <SymbolView
      name={{ ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' }}
      size={size}
      tintColor={color}
      weight="regular"
      style={styles.menuIcon}
    />
  );
}

function renderDeleteIcon({ size }: { size: number }) {
  return (
    <SymbolView
      name={{ ios: 'trash', android: 'delete', web: 'delete' }}
      size={size}
      tintColor={DANGER}
      weight="regular"
      style={styles.menuIcon}
    />
  );
}

export default function ChatDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversationId = typeof id === 'string' ? id : '';
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const composerProps = useChatComposer();
  const chatBackground = CHAT_BACKGROUND[colorScheme === 'dark' ? 'dark' : 'light'];
  const { session, user } = useSession();
  const currentUserId = user?.id ?? null;
  const currentUsername = user?.username ?? null;
  const currentAvatarUrl = user?.avatarUrl ?? null;

  const conversation = useChatStore((state) =>
    state.conversations.find((item) => item.id === conversationId)
  );
  const isDeleted = useChatStore((state) => Boolean(state.deletedConversationIds[conversationId]));
  const thread = useChatStore((state) => state.threads[conversationId]);
  const ensureConversation = useChatStore((state) => state.ensureConversation);
  const loadMessages = useChatStore((state) => state.loadMessages);
  const loadEarlierMessages = useChatStore((state) => state.loadEarlierMessages);

  const [socketState, setSocketState] = useState<SocketConnectionState>('connecting');
  const [sendError, setSendError] = useState<string | null>(null);
  // Keyed by conversation id so state resets cleanly when navigating between chats in-place.
  const [firstUnread, setFirstUnread] = useState<{
    conversationId: string;
    messageId: string | null;
  } | null>(null);
  // The message waiting for the user to confirm its deletion.
  const [deleteTarget, setDeleteTarget] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [missingFor, setMissingFor] = useState<string | null>(null);
  // Set once a fresh message page for this visit has succeeded (not just cached history).
  const [initialLoadFor, setInitialLoadFor] = useState<string | null>(null);
  const firstUnreadMessageId =
    firstUnread?.conversationId === conversationId ? firstUnread.messageId : null;
  const missingConversation = missingFor === conversationId || isDeleted;
  const initialLoadDone = initialLoadFor === conversationId;

  const isActive = useScreenActive();
  // Read by the socket handler, which must not reconnect when focus changes.
  const isActiveRef = useRef(isActive);
  useEffect(() => {
    isActiveRef.current = isActive;
  }, [isActive]);

  const socketRef = useRef<ReconnectingChatSocket<RoomServerEvent> | null>(null);
  const lastReadSentRef = useRef(0);
  const initialUnreadCapturedRef = useRef(false);
  const initialLoadDoneRef = useRef(false);
  const ackTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Client ids that already played the send chime (an ack can arrive over both WS and HTTP).
  // Reaction requests run one after another, so quick taps reach the server in order.
  const reactionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const chimedClientIdsRef = useRef(new Set<string>());

  useEffect(() => {
    preloadChatSounds();
  }, []);

  const playSendChime = useCallback((clientId: string) => {
    const chimed = chimedClientIdsRef.current;
    if (chimed.has(clientId)) return;
    chimed.add(clientId);
    playChatSound('send');
  }, []);

  const clearAckTimeout = useCallback((clientId: string | null | undefined) => {
    if (!clientId) {
      return;
    }
    const timers = ackTimersRef.current;
    const existing = timers.get(clientId);
    if (existing) {
      clearTimeout(existing);
      timers.delete(clientId);
    }
  }, []);

  // Fails a socket-sent message that never gets acknowledged so it can be retried by the user.
  const armAckTimeout = useCallback(
    (clientId: string) => {
      clearAckTimeout(clientId);
      const timers = ackTimersRef.current;
      timers.set(
        clientId,
        setTimeout(() => {
          timers.delete(clientId);
          // No-op unless the message is still pending (acknowledged messages are `sent`).
          useChatStore.getState().markOptimisticFailed(conversationId, clientId);
        }, ACK_TIMEOUT_MS)
      );
    },
    [conversationId, clearAckTimeout]
  );

  useEffect(() => {
    const timers = ackTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, [conversationId]);

  // Load conversation metadata and initial message page.
  useEffect(() => {
    if (!session || !conversationId) {
      return;
    }

    lastReadSentRef.current = 0;
    initialUnreadCapturedRef.current = false;
    initialLoadDoneRef.current = false;

    let cancelled = false;
    void ensureConversation(session, conversationId)
      .then((loaded) => {
        if (cancelled) return;
        if (!loaded) {
          setMissingFor(conversationId);
        }
      })
      .catch(() => {
        // Transient failure (offline): retried when the socket connects.
      });
    void loadMessages(session, conversationId).then((ok) => {
      if (!cancelled && ok) {
        initialLoadDoneRef.current = true;
        setInitialLoadFor(conversationId);
      }
    });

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
        try {
          const { ticket } = await requestWsTicket(session, {
            scope: 'room',
            conversationId,
          });
          return buildWebSocketUrl(
            `/api/v1/chats/${encodeURIComponent(conversationId)}/ws?ticket=${encodeURIComponent(ticket)}`
          );
        } catch (error) {
          if (error instanceof AuthApiError && error.status === 404) {
            useChatStore.getState().markConversationDeleted(conversationId);
            setMissingFor(conversationId);
          }
          throw error;
        }
      },
      onStateChange: (nextState) => {
        setSocketState(nextState);
      },
      onOpen: () => {
        const store = useChatStore.getState();

        // Metadata or initial history may have failed to load while offline.
        void store
          .ensureConversation(session, conversationId)
          .then((loaded) => {
            if (!loaded) setMissingFor(conversationId);
          })
          .catch(() => undefined);

        if (!initialLoadDoneRef.current) {
          void store.loadMessages(session, conversationId).then((ok) => {
            if (ok) {
              initialLoadDoneRef.current = true;
              setInitialLoadFor(conversationId);
            }
          });
        }

        // Resend messages that were still unacknowledged when the connection dropped in oldest-first
        // order so server `seq` order matches the user's send order (deduped by clientId).
        const items = store.threads[conversationId]?.messages ?? [];
        const pendingOldestFirst = items
          .filter(
            (item) =>
              item.status === 'pending' && item.clientId && item.senderId === currentUserId
          )
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

        for (const item of pendingOldestFirst) {
          // A voice message is an upload of its own, not affected by the socket.
          if (!item.clientId || item.audio) continue;
          const sent = socketRef.current?.sendJson({
            type: 'message.send',
            text: item.text,
            clientId: item.clientId,
          });
          if (sent) {
            armAckTimeout(item.clientId);
          }
        }
      },
      onEvent: (event) => {
        const store = useChatStore.getState();

        if (event.type === 'room.ready') {
          store.applyRoomReady(conversationId, event.myReadSeq, event.peerReadSeq);
          // Messages deleted while this device was not connected.
          store.removeMessages(conversationId, event.deletedMessageIds ?? []);
          store.applyReactions(conversationId, event.reactionUpdates ?? []);
          store.applyVoiceUpdates(conversationId, event.voiceUpdates ?? []);

          const currentMessages = useChatStore.getState().threads[conversationId]?.messages ?? [];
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
          const { message } = event;
          if (message.senderId === currentUserId) {
            // Our own message echoed back: chime only if this device sent it and was awaiting the
            // ack (not a message sent from another device, nor a late ack after it failed).
            if (message.clientId && ackTimersRef.current.has(message.clientId)) {
              playSendChime(message.clientId);
            }
          } else if (
            isActiveRef.current &&
            !store.threads[conversationId]?.messages.some((item) => item.id === message.id)
          ) {
            // A new message from the other person while the chat is on screen.
            playChatSound('receive');
            hapticIncoming();
          }
          clearAckTimeout(event.message.clientId);
          setSendError(null);
          store.reconcileServerMessage(conversationId, event.message, currentUserId);
          return;
        }

        if (event.type === 'message.deleted') {
          store.removeMessages(conversationId, [event.messageId]);
          return;
        }

        if (event.type === 'message.reactions') {
          store.applyReactions(conversationId, [event]);
          return;
        }

        if (event.type === 'message.voice') {
          store.applyVoiceUpdates(conversationId, [event]);
          return;
        }

        if (event.type === 'read.updated') {
          store.applyReadUpdate(conversationId, event.userId, event.readSeq, currentUserId);
          return;
        }

        if (event.type === 'error') {
          haptic('error');
          if (event.clientId) {
            clearAckTimeout(event.clientId);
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
  }, [session, currentUserId, conversationId, armAckTimeout, clearAckTimeout, playSendChime]);

  // Capture the first unread incoming message once when the thread opens so the divider stays fixed.
  useEffect(() => {
    // Wait for the fresh page: the cached thread from an earlier visit lacks newer messages.
    if (
      initialUnreadCapturedRef.current ||
      !initialLoadDone ||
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
    setFirstUnread({ conversationId, messageId: oldestUnreadId });
  }, [thread, currentUserId, initialLoadDone, conversationId]);

  // Automatically mark incoming peer messages as read, but only while the user can actually see
  // this chat (screen focused and app in the foreground) and after the divider position is fixed.
  useEffect(() => {
    if (!session || !currentUserId || !conversationId || !thread || !isActive || !initialLoadDone) {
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
  }, [session, currentUserId, conversationId, thread, isActive, initialLoadDone]);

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
        armAckTimeout(clientId);
        return;
      }

      try {
        const res = await sendMessageHttp(session, conversationId, { text, clientId });
        clearAckTimeout(clientId);
        playSendChime(clientId);
        useChatStore.getState().reconcileServerMessage(conversationId, res.message, currentUserId);
      } catch (err) {
        clearAckTimeout(clientId);
        useChatStore.getState().markOptimisticFailed(conversationId, clientId);
        haptic('error');
        setSendError(err instanceof Error ? err.message : 'Could not send message.');
      }
    },
    [session, currentUserId, conversationId, armAckTimeout, clearAckTimeout, playSendChime]
  );

  const dispatchVoice = useCallback(
    async (clientId: string, audio: { duration: number; waveform: number[] }) => {
      const uri = voiceFileUri(clientId);
      if (!session || !currentUserId || !conversationId) {
        return;
      }
      setSendError(null);
      try {
        if (!uri) {
          throw new Error('The recording is no longer on this device.');
        }
        const res = await sendVoiceMessage(session, conversationId, {
          uri,
          clientId,
          duration: audio.duration,
          waveform: audio.waveform,
        });
        playSendChime(clientId);
        useChatStore.getState().reconcileServerMessage(conversationId, res.message, currentUserId);
      } catch (err) {
        useChatStore.getState().markOptimisticFailed(conversationId, clientId);
        haptic('error');
        setSendError(err instanceof Error ? err.message : 'Could not send the voice message.');
      }
    },
    [session, currentUserId, conversationId, playSendChime]
  );

  const handleSend = useCallback(
    (newMessages: IMessage[] = []) => {
      if (!currentUserId || !conversationId) {
        return;
      }

      for (const incoming of newMessages) {
        if (incoming.audio) {
          haptic('press');
          const clientId = generateClientId();
          const audio = {
            duration: Math.max(0.1, Math.min(incoming.duration ?? 0, MAX_VOICE_SECONDS)),
            // The recorder gives levels from 0 to 1.
            waveform: (incoming.waveform ?? []).map((level) => Math.round(level * 31)),
          };
          rememberVoiceFile(clientId, incoming.audio);
          useChatStore.getState().addOptimisticMessage(conversationId, {
            id: clientId,
            seq: null,
            clientId,
            senderId: currentUserId,
            text: VOICE_MESSAGE_TEXT,
            createdAt: new Date().toISOString(),
            status: 'pending',
            audio: { ...audio, transcription: null, transcriptionStatus: null },
          });
          void dispatchVoice(clientId, audio);
          continue;
        }

        const trimmed = incoming.text.trim();
        if (!trimmed) continue;

        haptic('press');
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
    [currentUserId, conversationId, dispatchMessage, dispatchVoice]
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
      if (existing?.audio) {
        haptic('press');
        useChatStore.getState().retryOptimistic(conversationId, clientId);
        void dispatchVoice(clientId, existing.audio);
        return;
      }
      const text = (existing?.text ?? failed.text).trim();
      if (!text) return;

      haptic('press');
      if (existing) {
        // Flip the existing failed bubble back to pending (a plain merge would keep it failed).
        useChatStore.getState().retryOptimistic(conversationId, clientId);
      } else {
        useChatStore.getState().addOptimisticMessage(conversationId, {
          id: clientId,
          seq: null,
          clientId,
          senderId: currentUserId,
          text,
          createdAt: new Date().toISOString(),
          status: 'pending',
        });
      }
      void dispatchMessage(text, clientId);
    },
    [currentUserId, conversationId, dispatchMessage, dispatchVoice]
  );

  const requestDelete = useCallback(
    (message: IMessage) => {
      const messageId = String(message._id);
      haptic('tap');
      if (message.isFailed) {
        // Never reached the server, so there is nothing to confirm or delete there.
        useChatStore.getState().removeMessages(conversationId, [messageId]);
        return;
      }
      Keyboard.dismiss();
      setDeleteTarget({ conversationId, messageId });
    },
    [conversationId]
  );

  const confirmDelete = async () => {
    if (!session || !deleteTarget || deleting) {
      return;
    }
    const target = deleteTarget;
    setDeleting(true);
    setSendError(null);
    try {
      await deleteMessage(session, target.conversationId, target.messageId);
      const store = useChatStore.getState();
      store.removeMessages(target.conversationId, [target.messageId]);
      // Every loaded message is gone but older ones exist: fetch them.
      const left = useChatStore.getState().threads[target.conversationId];
      if (left?.hasMore && !left.messages.some((item) => item.seq !== null)) {
        void store.loadMessages(session, target.conversationId);
      }
    } catch (err) {
      haptic('error');
      setSendError(err instanceof Error ? err.message : 'Could not delete message.');
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const peerUsername = conversation?.peer.username ?? null;
  const peerAvatarUrl = conversation?.peer.avatarUrl ?? null;
  const peerAgent = conversation?.peer.agent ?? null;

  const getMessageActions = useCallback(
    (message: IMessage): MessageMenuItem[] => {
      if (message.system) {
        return [];
      }
      const items: MessageMenuItem[] = [];
      if (message.isFailed && currentUserId != null && message.user._id === currentUserId) {
        items.push({
          key: 'retry',
          label: 'Retry',
          icon: renderRetryIcon,
          onPress: () => handleRetryMessage(message),
        });
      }
      // For a voice message: what was said, once it is transcribed.
      const text = message.text || message.transcription;
      if (text) {
        items.push({
          key: 'copy',
          label: 'Copy',
          icon: renderCopyIcon,
          onPress: () => {
            haptic('select');
            copyTextToClipboard(text);
          },
        });
        if (canShareText) {
          items.push({
            key: 'share',
            label: 'Share',
            icon: renderShareIcon,
            onPress: () => {
              haptic('tap');
              shareText(text).catch(() => {
                haptic('error');
                setSendError('Could not share the message.');
              });
            },
          });
        }
      }
      // Your own messages, and in an agent chat the agent's too (the server enforces the same).
      const canDelete =
        !message.pending &&
        currentUserId != null &&
        (message.user._id === currentUserId || peerAgent !== null);
      if (canDelete) {
        items.push({
          key: 'delete',
          label: 'Delete',
          icon: renderDeleteIcon,
          destructive: true,
          onPress: () => requestDelete(message),
        });
      }
      return items;
    },
    [currentUserId, peerAgent, handleRetryMessage, requestDelete]
  );

  const peerReadSeq = thread?.peerReadSeq ?? conversation?.peerReadSeq ?? 0;

  const handleReactionPress = useCallback(
    (message: IMessage, emoji: string) => {
      const messageId = String(message._id);
      const find = () =>
        useChatStore
          .getState()
          .threads[conversationId]?.messages.find((item) => item.id === messageId);
      const shown = find();
      // A message that is not on the server yet cannot take a reaction.
      if (!session || !currentUserId || !shown || shown.status !== 'sent') {
        return;
      }

      const [toggled] = toggleReaction(
        [{ ...message, reactions: shown.reactions ?? [] }],
        message._id,
        emoji,
        currentUserId
      );
      const reactions = (toggled.reactions ?? []).map((item) => ({
        emoji: item.emoji,
        userIds: item.userIds.map(String),
      }));
      const active = reactions.some(
        (item) => item.emoji === emoji && item.userIds.includes(currentUserId)
      );
      haptic('select');
      setSendError(null);
      useChatStore.getState().showReactions(conversationId, messageId, reactions);

      reactionQueueRef.current = reactionQueueRef.current.then(async () => {
        try {
          const state = await setMessageReaction(session, conversationId, messageId, {
            emoji,
            active,
          });
          useChatStore.getState().applyReactions(conversationId, [{ messageId, ...state }]);
        } catch (err) {
          setSendError(err instanceof Error ? err.message : 'Could not save your reaction.');
          // Take back just this emoji: others may have changed since.
          const now = find()?.reactions ?? [];
          const without = now
            .map((item) =>
              item.emoji === emoji
                ? { ...item, userIds: item.userIds.filter((userId) => userId !== currentUserId) }
                : item
            )
            .filter((item) => item.userIds.length > 0);
          const restored = active
            ? without
            : without.some((item) => item.emoji === emoji)
              ? without.map((item) =>
                  item.emoji === emoji
                    ? { ...item, userIds: [...item.userIds, currentUserId] }
                    : item
                )
              : [...without, { emoji, userIds: [currentUserId] }];
          useChatStore.getState().showReactions(conversationId, messageId, restored);
        }
      });
    },
    [session, currentUserId, conversationId]
  );

  // Who reacted: one-to-one chats show a small avatar in the pill instead of a count. Not on web,
  // where the library draws the avatar as a <button> inside the pill's own <button>.
  const chatReactions = useMemo(
    () => ({
      onReactionPress: handleReactionPress,
      getUser: (userId: string | number) => {
        if (Platform.OS === 'web') {
          return undefined;
        }
        if (userId === currentUserId) {
          return {
            _id: userId,
            name: currentUsername ?? 'You',
            avatar: currentAvatarUrl ?? undefined,
          };
        }
        return {
          _id: userId,
          name: peerAgent?.name ?? peerUsername ?? 'Chat',
          avatar: peerAgent
            ? () => (
                <AgentAvatar
                  color={peerAgent.color}
                  eyes={peerAgent.eyes}
                  size={REACTION_AVATAR_SIZE}
                />
              )
            : (peerAvatarUrl ?? undefined),
        };
      },
    }),
    [
      handleReactionPress,
      currentUserId,
      currentUsername,
      currentAvatarUrl,
      peerAgent,
      peerUsername,
      peerAvatarUrl,
    ]
  );

  // Playing stops when the chat is left.
  useEffect(() => () => stopVoice(), [conversationId]);

  const audioRecording = useMemo(
    () => ({
      maxDurationMs: MAX_VOICE_SECONDS * 1000,
      onPermissionDenied: () =>
        setSendError('Allow access to the microphone in your settings to send voice messages.'),
      onTooShort: () => setSendError('Hold the button to record a voice message.'),
      onError: (error: unknown) => {
        if (__DEV__) console.warn('Voice recording failed', error);
        setSendError('Could not record a voice message.');
      },
      onDiscardRecording: discardRecording,
      onAudioSessionChange: (held: boolean) => {
        if (held) {
          setSendError(null);
          stopVoice({ forRecording: true });
        } else {
          restoreChatAudioMode();
        }
      },
    }),
    []
  );

  const renderVoiceNote = useCallback(
    ({ currentMessage, position }: MessageAudioProps<IMessage>) => {
      const voice = (currentMessage as ChatIMessage).voice;
      if (!voice?.audio) {
        return null;
      }
      const fileKey = voiceFileKey(voice);
      return (
        <VoiceNote
          fileKey={fileKey}
          audio={voice.audio}
          position={position ?? 'left'}
          load={async () => {
            const local = voiceFileUri(fileKey);
            if (local) return local;
            if (!session) throw new Error('Not signed in');
            return saveVoiceFile(
              fileKey,
              await fetchVoiceRecording(session, conversationId, voice.id)
            );
          }}
          onError={setSendError}
        />
      );
    },
    [session, conversationId]
  );

  const chatMessages = useMemo<ChatIMessage[]>(() => {
    const items = thread?.messages ?? [];
    const myName = currentUsername ? `@${currentUsername}` : 'You';
    const peerName = peerAgent ? peerAgent.name : peerUsername ? `@${peerUsername}` : 'Chat';

    return items.map((msg) => {
      const isMine = msg.senderId === currentUserId;
      const isRead = isMine && msg.status === 'sent' && msg.seq !== null && msg.seq <= peerReadSeq;
      return {
        _id: msg.id,
        text: msg.audio ? '' : withLinkTitles(msg.text, msg.links),
        ...(msg.audio
          ? {
              // Only marks the message as audio: `renderVoiceNote` finds the recording itself.
              audio: `voice:${voiceFileKey(msg)}`,
              duration: msg.audio.duration,
              transcription: msg.audio.transcription ?? undefined,
              voice: msg,
            }
          : null),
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
        reactions: msg.reactions,
        links: msg.links,
        fromAgent: peerAgent !== null && !isMine,
      };
    });
  }, [
    thread?.messages,
    currentUserId,
    currentUsername,
    currentAvatarUrl,
    peerUsername,
    peerAvatarUrl,
    peerAgent,
    peerReadSeq,
  ]);

  // False once the message is gone, e.g. deleted on another device while the dialog is open.
  const deleteTargetExists =
    deleteTarget?.conversationId === conversationId &&
    Boolean(thread?.messages.some((item) => item.id === deleteTarget.messageId));

  const handleLoadEarlier = useCallback(() => {
    if (session && conversationId) {
      void loadEarlierMessages(session, conversationId);
    }
  }, [session, conversationId, loadEarlierMessages]);

  return (
    <View style={[styles.screen, { backgroundColor: chatBackground }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: Math.max(insets.top, Spacing.three),
            backgroundColor: theme.background,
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

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={peerAgent ? `${peerAgent.name}, agent details` : 'Chat details'}
          disabled={!conversation || missingConversation}
          onPress={() =>
            router.push({ pathname: '/chat/[id]/details', params: { id: conversationId } })
          }
          style={({ pressed }) => [styles.titleGroup, pressed && styles.pressed]}>
          <AvatarBadge
            username={peerUsername}
            imageUrl={peerAvatarUrl}
            agent={peerAgent}
            size={40}
          />
          <View style={styles.titleText}>
            <ThemedText numberOfLines={1} style={styles.peerTitle}>
              {peerAgent ? peerAgent.name : peerUsername ? `@${peerUsername}` : 'Direct chat'}
            </ThemedText>
            {peerAgent ? (
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                @{peerUsername} · AI agent
              </ThemedText>
            ) : null}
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
          {socketState === 'reconnecting' ? <Pill label="OFFLINE" color={TINTS.amber} /> : null}
          {conversation && !missingConversation ? (
            <Icon name="chevron-right" size={18} color={theme.textSecondary} />
          ) : null}
        </Pressable>
      </View>

      <View
        style={[
          styles.container,
          contentWidth !== undefined && { width: contentWidth },
        ]}>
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
              {...composerProps}
              enableGestureHandlerRootView={false}
              messages={chatMessages}
              onSend={handleSend}
              onRetryMessage={handleRetryMessage}
              reply={CHAT_REPLY}
              reactions={chatReactions}
              defaultMessageActions={false}
              messageActions={getMessageActions}
              user={{
                _id: user?.id ?? 'me',
                name: user?.username ? `@${user.username}` : 'You',
                avatar: user?.avatarUrl ?? undefined,
              }}
              isGroupChat={false}
              colorScheme={colorScheme}
              theme={{ colors: { background: CHAT_BACKGROUND.light } }}
              darkTheme={{ colors: { background: CHAT_BACKGROUND.dark } }}
              isLoading={thread?.status === 'loading' && chatMessages.length === 0}
              firstUnreadMessageId={firstUnreadMessageId}
              bottomInset={insets.bottom}
              attachments={false}
              audioRecording={audioRecording}
              renderMessageAudio={renderVoiceNote}
              renderBubble={renderBubble}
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

      {deleteTargetExists && !missingConversation ? (
        <DeleteMessageDialog
          forBoth={peerAgent === null}
          deleting={deleting}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}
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
  menuIcon: {
    pointerEvents: 'none',
  },
});
