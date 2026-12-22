import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { AgentAvatar } from '@/components/agent-avatar';
import { Icon } from '@/components/icon';
import { DANGER, Group, Row, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import type { Agent } from '@/lib/agents-api';
import { useAgentsStore } from '@/store/agents-store';
import { useChatStore } from '@/store/chat-store';

/** Agent Space (`/profile/space`): the user's AI agents. Tapping one opens its chat. */
export default function AgentSpaceScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const { agents, status, error, load } = useAgentsStore();
  const openDirectChat = useChatStore((state) => state.openDirectChat);

  const [openingId, setOpeningId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    if (session) {
      void load(session);
    }
  }, [session, load]);

  const handleRefresh = useCallback(async () => {
    if (!session) return;
    setIsRefreshing(true);
    await load(session);
    setIsRefreshing(false);
  }, [session, load]);

  const handleOpen = async (agent: Agent) => {
    if (!session || openingId) return;
    setOpeningId(agent.userId);
    setOpenError(null);
    try {
      const conversation = await openDirectChat(session, agent.userId);
      router.push({ pathname: '/chat/[id]', params: { id: conversation.id } });
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : 'Could not open the chat');
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <SubPage
      title="Agent Space"
      subtitle="Your AI agents. Tap one to chat."
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />}>
      <Group>
        <Row
          icon={{ ios: 'plus', android: 'add', web: 'add' }}
          tint={TINTS.blue}
          title="Create new agent"
          subtitle="Build an AI assistant you can chat with"
          onPress={() => router.push('/agents/create')}
        />
      </Group>

      {openError ? (
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          {openError}
        </ThemedText>
      ) : null}

      {agents.length > 0 ? (
        <View style={styles.section}>
          <SectionLabel>Your agents</SectionLabel>
          <Group>
            {agents.map((agent) => (
              <Pressable
                key={agent.userId}
                accessibilityRole="button"
                accessibilityLabel={`Chat with ${agent.name}`}
                disabled={openingId !== null}
                onPress={() => handleOpen(agent)}
                style={({ pressed }) => [
                  styles.agentRow,
                  (pressed || openingId === agent.userId) && styles.pressed,
                ]}>
                <AgentAvatar color={agent.color} eyes={agent.eyes} size={48} />
                <View style={styles.agentText}>
                  <ThemedText style={styles.agentName} numberOfLines={1}>
                    {agent.name}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                    @{agent.handle}
                    {agent.description ? ` · ${agent.description}` : ''}
                  </ThemedText>
                </View>
                {openingId === agent.userId ? (
                  <ActivityIndicator size="small" color={theme.text} />
                ) : (
                  <Icon name="chevron-right" size={18} color={theme.textSecondary} />
                )}
              </Pressable>
            ))}
          </Group>
        </View>
      ) : status === 'error' ? (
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
      ) : status === 'ready' ? (
        <ThemedText themeColor="textSecondary" style={styles.empty}>
          No agents yet.
        </ThemedText>
      ) : (
        <ActivityIndicator color={theme.text} style={styles.centered} />
      )}
    </SubPage>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  agentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    minHeight: 72,
  },
  agentText: {
    flex: 1,
    gap: 2,
  },
  agentName: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '600',
  },
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.five,
  },
  empty: {
    textAlign: 'center',
    paddingVertical: Spacing.four,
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
