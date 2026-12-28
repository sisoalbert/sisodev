import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AgentDetailsSections } from '@/components/agent-details';
import { AvatarBadge } from '@/components/avatar-badge';
import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';
import { Pressable } from '@/components/pressable';
import { DANGER, Group, HeaderButton, Row, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { formatReminderTime } from '@/lib/reminder-format';
import { useAgentsStore } from '@/store/agents-store';
import { useChatStore } from '@/store/chat-store';

/** Who a chat is with (`/chat/<id>/details`), opened from the chat header. */
export default function ChatDetailsScreen() {
  const theme = useTheme();
  const navigation = useNavigation();
  const { session } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const current = useChatStore((state) => state.conversations.find((item) => item.id === id));
  const isDeleted = useChatStore((state) => Boolean(state.deletedConversationIds[id]));
  const ensureConversation = useChatStore((state) => state.ensureConversation);
  const removeAgent = useAgentsStore((state) => state.remove);
  const [failed, setFailed] = useState(false);
  /** Bumped by "Try again". */
  const [loadKey, setLoadKey] = useState(0);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  /**
   * Kept while deleting: the inbox can report the chat gone before the request finishes, and the
   * page should not turn into "no longer available" as it slides away.
   */
  const [deleting, setDeleting] = useState<typeof current>(undefined);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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

  const conversation = deleting ?? current;

  if (!conversation || (isDeleted && !deleting)) {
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

  const handleDeleteAgent = async () => {
    if (!session || deleting) return;
    setDeleting(conversation);
    setDeleteError(null);
    try {
      await removeAgent(session, peer.id);
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : 'Could not delete the agent.');
      setDeleting(undefined);
      return;
    }
    // Its chat is gone too.
    useChatStore.getState().markConversationDeleted(id);
    // Another screen (e.g. a tapped notification) may have opened on top meanwhile.
    if (navigation.isFocused()) {
      router.dismissTo('/');
    } else {
      setDeleting(undefined);
    }
  };

  const page = (
    <SubPage
      title={agent ? agent.name : `@${peer.username}`}
      subtitle={agent ? `@${peer.username} · AI agent` : undefined}
      backHref={backHref}
      headerAction={
        agent ? (
          <HeaderButton
            accessibilityLabel={`Delete ${agent.name}`}
            onPress={() => {
              setDeleteError(null);
              setConfirmingDelete(true);
            }}>
            <SymbolView
              name={{ ios: 'trash', android: 'delete', web: 'delete' }}
              size={18}
              tintColor={DANGER}
              weight="medium"
            />
          </HeaderButton>
        ) : undefined
      }>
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

  return (
    <View style={styles.screen}>
      {page}
      {agent && confirmingDelete ? (
        <ConfirmDeleteDialog
          title={`Delete ${agent.name}?`}
          message="Its chat, memory and reminders will be deleted too. This cannot be undone."
          deleting={deleting !== undefined}
          error={deleteError}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => void handleDeleteAgent()}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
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
