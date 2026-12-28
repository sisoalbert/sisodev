import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';

import { AgentOffice } from '@/components/office/agent-office';
import { AgentPanel } from '@/components/office/agent-panel';
import { CreateAgentButton } from '@/components/office/create-agent-button';
import { Pressable } from '@/components/pressable';
import { DANGER, SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { agentStatus } from '@/lib/agent-status';
import type { Agent } from '@/lib/agents-api';
import { haptic } from '@/lib/haptics';
import { useAgentsStore } from '@/store/agents-store';
import { useChatStore } from '@/store/chat-store';

/** How often a reply that never came is looked for, to stop showing its agent as running. */
const CLOCK_MS = 10_000;

/** Agent Space (`/profile/space`): an office with a desk for each of the user's AI agents. */
export default function AgentSpaceScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const { agents, status, error, load } = useAgentsStore();
  // Kept live by the inbox socket (hooks/use-chat-inbox.ts), so statuses change on their own.
  const conversations = useChatStore((state) => state.conversations);
  const conversationsStatus = useChatStore((state) => state.conversationsStatus);
  const loadConversations = useChatStore((state) => state.loadConversations);
  const openDirectChat = useChatStore((state) => state.openDirectChat);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (session) {
      void load(session);
    }
  }, [session, load]);

  useFocusEffect(
    useCallback(() => {
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
      return () => clearInterval(timer);
    }, [])
  );

  const handleRefresh = useCallback(async () => {
    if (!session) return;
    haptic('tap');
    setIsRefreshing(true);
    await Promise.all([load(session), loadConversations(session)]);
    setIsRefreshing(false);
  }, [session, load, loadConversations]);

  const conversationWith = (agent: Agent) =>
    conversations.find((conversation) => conversation.peer.id === agent.userId);
  const selected = agents.find((agent) => agent.userId === selectedId);

  const handleSelect = (agent: Agent) => {
    setOpenError(null);
    setSelectedId(agent.userId);
  };

  const handleCreate = () => router.push('/agents/create');

  const handleOpenChat = async (agent: Agent) => {
    if (!session || opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      const conversation = await openDirectChat(session, agent.userId);
      // The panel is a modal: close it first or it would stay on top of the chat.
      setSelectedId(null);
      router.push({ pathname: '/chat/[id]', params: { id: conversation.id } });
    } catch (e) {
      haptic('error');
      setOpenError(e instanceof Error ? e.message : 'Could not open the chat');
    } finally {
      setOpening(false);
    }
  };

  const failed = status === 'error';

  return (
    <SubPage
      title="Agent Space"
      subtitle={
        status === 'ready' && agents.length === 0
          ? 'Create your first agent to fill this desk.'
          : 'Tap an agent to see what it is up to.'
      }
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />}>
      {failed ? (
        <View style={styles.centered}>
          <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
            {error ?? 'Could not load your agents'}
          </ThemedText>
          <Pressable
            accessibilityRole="button"
            onPress={() => session && load(session)}
            style={({ pressed }) => [
              styles.retryButton,
              { borderColor: theme.text },
              pressed && styles.pressed,
            ]}>
            <ThemedText type="smallBold">Try again</ThemedText>
          </Pressable>
        </View>
      ) : null}

      {failed && agents.length === 0 ? null : (
        <AgentOffice
          agents={agents}
          loading={agents.length === 0 && status !== 'ready'}
          statusOf={(agent) => agentStatus(conversationWith(agent), now)}
          onSelect={handleSelect}
          onCreate={handleCreate}
        />
      )}

      <CreateAgentButton agentCount={agents.length} onPress={handleCreate} />

      {selected ? (
        <AgentPanel
          agent={selected}
          status={agentStatus(conversationWith(selected), now)}
          conversation={conversationWith(selected)}
          conversationNote={
            conversationsStatus === 'ready'
              ? 'No messages yet'
              : conversationsStatus === 'error'
                ? 'Could not load your chats'
                : 'Loading…'
          }
          opening={opening}
          error={openError}
          onOpenChat={() => handleOpenChat(selected)}
          onClose={() => setSelectedId(null)}
        />
      ) : null}
    </SubPage>
  );
}

const styles = StyleSheet.create({
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.three,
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
  errorText: {
    color: DANGER,
  },
});
