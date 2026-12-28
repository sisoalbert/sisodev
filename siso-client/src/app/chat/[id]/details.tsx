import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AgentDetailsSections } from '@/components/agent-details';
import { AvatarBadge } from '@/components/avatar-badge';
import { DANGER, Group, Row, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { formatReminderTime } from '@/lib/reminder-format';
import { useChatStore } from '@/store/chat-store';

/** Who a chat is with (`/chat/<id>/details`), opened from the chat header. */
export default function ChatDetailsScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversation = useChatStore((state) => state.conversations.find((item) => item.id === id));
  const isDeleted = useChatStore((state) => Boolean(state.deletedConversationIds[id]));
  const ensureConversation = useChatStore((state) => state.ensureConversation);
  const [failed, setFailed] = useState(false);
  /** Bumped by "Try again". */
  const [loadKey, setLoadKey] = useState(0);

  // Already in the store when coming from the chat; loaded when opened from a link.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    ensureConversation(session, id).catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [session, id, ensureConversation, loadKey]);

  const backHref = { pathname: '/chat/[id]', params: { id } } as const;

  if (!conversation || isDeleted) {
    return (
      <SubPage title="Details" backHref="/">
        <View style={styles.centered}>
          {isDeleted ? (
            <ThemedText themeColor="textSecondary">This chat is no longer available.</ThemedText>
          ) : failed ? (
            <>
              <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
                Could not load this chat.
              </ThemedText>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setFailed(false);
                  setLoadKey((key) => key + 1);
                }}
                style={({ pressed }) => [
                  styles.retryButton,
                  { borderColor: theme.text },
                  pressed && styles.pressed,
                ]}>
                <ThemedText type="smallBold">Try again</ThemedText>
              </Pressable>
            </>
          ) : (
            <ActivityIndicator color={theme.text} />
          )}
        </View>
      </SubPage>
    );
  }

  const { peer } = conversation;
  const agent = peer.agent ?? null;

  return (
    <SubPage
      title={agent ? agent.name : `@${peer.username}`}
      subtitle={agent ? `@${peer.username} · AI agent` : undefined}
      backHref={backHref}>
      <AvatarBadge username={peer.username} imageUrl={peer.avatarUrl} agent={agent} size={88} />

      {agent ? (
        <AgentDetailsSections agentUserId={peer.id} conversationId={id} />
      ) : (
        <Group>
          <Row
            icon={{ ios: 'calendar', android: 'calendar_today', web: 'calendar_today' }}
            tint={TINTS.blue}
            title="Chatting since"
            subtitle={formatReminderTime(new Date(conversation.createdAt))}
          />
          <Row
            icon={{ ios: 'bubble.left', android: 'chat', web: 'chat' }}
            tint={TINTS.green}
            title="Last message"
            subtitle={
              conversation.lastMessage
                ? formatReminderTime(new Date(conversation.lastMessage.createdAt))
                : 'No messages yet'
            }
          />
        </Group>
      )}
    </SubPage>
  );
}

const styles = StyleSheet.create({
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.five,
  },
  errorText: {
    color: DANGER,
  },
  retryButton: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  pressed: {
    opacity: 0.65,
  },
});
