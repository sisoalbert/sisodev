import { router, useFocusEffect } from 'expo-router';
import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, TextInput, View } from 'react-native';

import { AgentAvatar } from '@/components/agent-avatar';
import { AvatarBadge } from '@/components/avatar-badge';
import { Icon } from '@/components/icon';
import { Pressable } from '@/components/pressable';
import { DANGER, Group, Pill, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import type { Agent } from '@/lib/agents-api';
import { type PeerUser, searchUsers } from '@/lib/chat-api';
import { haptic } from '@/lib/haptics';
import { useAgentsStore } from '@/store/agents-store';
import { useChatStore } from '@/store/chat-store';

type SearchResultState = {
  query: string;
  users: PeerUser[];
  error: string | null;
};

export default function NewChatScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const openDirectChat = useChatStore((state) => state.openDirectChat);
  const agents = useAgentsStore((state) => state.agents);
  const loadAgents = useAgentsStore((state) => state.load);
  const removeAgent = useAgentsStore((state) => state.remove);

  const [managingAgents, setManagingAgents] = useState(false);
  // The agent whose Delete button was tapped once and now waits for a second tap.
  const [confirmingAgentId, setConfirmingAgentId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [searchState, setSearchState] = useState<SearchResultState>({
    query: '',
    users: [],
    error: null,
  });
  const [openingUserId, setOpeningUserId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  // On web, static hydration or client-side stack transitions can miss `autoFocus` or
  // focus the DOM input before `onFocus` attaches, so sync/focus on screen focus.
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'web') return;
      const frame = requestAnimationFrame(() => {
        const input = inputRef.current;
        if (!input) return;
        if (input.isFocused()) {
          setSearchFocused(true);
          return;
        }
        input.focus();
        if (input.isFocused()) {
          setSearchFocused(true);
        }
      });
      return () => cancelAnimationFrame(frame);
    }, [])
  );

  useEffect(() => {
    if (session) {
      void loadAgents(session);
    }
  }, [session, loadAgents]);

  const trimmed = query.trim();
  const normalizedPrefix = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
  const canSearch = trimmed.includes('@')
    ? trimmed.indexOf('@') > 0 || normalizedPrefix.length >= 2
    : trimmed.length >= 2;

  useEffect(() => {
    if (!session || !canSearch) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      searchUsers(session, trimmed)
        .then((users) => {
          if (cancelled) return;
          setSearchState({ query: trimmed, users, error: null });
        })
        .catch((err) => {
          if (cancelled) return;
          setSearchState({
            query: trimmed,
            users: [],
            error: err instanceof Error ? err.message : 'Could not search users.',
          });
        });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [session, trimmed, canSearch]);

  const searching = Boolean(session && canSearch && searchState.query !== trimmed);
  const results = canSearch && searchState.query === trimmed ? searchState.users : [];
  const error = openError ?? (canSearch && searchState.query === trimmed ? searchState.error : null);

  const handleDeleteAgent = async (agent: Agent) => {
    if (!session || openingUserId) return;
    if (confirmingAgentId !== agent.userId) {
      setConfirmingAgentId(agent.userId);
      return;
    }
    setOpeningUserId(agent.userId);
    setOpenError(null);
    try {
      await removeAgent(session, agent.userId);
      haptic('success');
      // Its chat is gone too: refresh the Messages list.
      void useChatStore.getState().loadConversations(session);
      setConfirmingAgentId(null);
    } catch (err) {
      haptic('error');
      setOpenError(err instanceof Error ? err.message : 'Could not delete the agent.');
    } finally {
      setOpeningUserId(null);
    }
  };

  const handleSelectUser = async (peer: { id: string }) => {
    if (!session || openingUserId) return;
    setOpeningUserId(peer.id);
    setOpenError(null);
    try {
      const conversation = await openDirectChat(session, peer.id);
      router.replace({ pathname: '/chat/[id]', params: { id: conversation.id } });
    } catch (err) {
      haptic('error');
      setOpenError(err instanceof Error ? err.message : 'Could not start the chat.');
      setOpeningUserId(null);
    }
  };

  return (
    <SubPage title="New chat" subtitle="Find someone by @username or exact email.">
      <View style={styles.searchSection}>
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: theme.backgroundElement,
              borderColor: searchFocused ? theme.textSecondary : theme.backgroundSelected,
            },
          ]}>
          <Pressable
            haptic={false}
            accessible={false}
            tabIndex={-1}
            onPress={() => inputRef.current?.focus()}
            style={[styles.searchIconHit, WebNoOutlineStyle]}>
            <Icon name="search" size={18} color={theme.textSecondary} />
          </Pressable>
          <TextInput
            ref={inputRef}
            value={query}
            onChangeText={setQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="Search @username or email..."
            placeholderTextColor={theme.textSecondary}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            {...(Platform.OS === 'web'
              ? { blurOnSubmit: false }
              : { submitBehavior: 'submit' as const })}
            accessibilityLabel="Search users by username or exact email"
            style={[styles.searchInput, { color: theme.text }]}
          />
          {searching ? (
            <ActivityIndicator size="small" color={theme.textSecondary} style={styles.searchTrailing} />
          ) : query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              hitSlop={8}
              style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]}>
              <ThemedText type="smallBold" themeColor="textSecondary">
                Clear
              </ThemedText>
            </Pressable>
          ) : null}
        </View>

        <ThemedText type="small" themeColor="textSecondary" style={styles.hint}>
          Type at least 2 characters of a username, or enter a full email address.
        </ThemedText>
      </View>

      {error ? (
        <ThemedText type="small" accessibilityRole="alert" style={styles.errorText}>
          {error}
        </ThemedText>
      ) : null}

      {trimmed === '' ? (
        <View style={styles.resultsSection}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Create a new AI agent"
            onPress={() => router.push('/agents/create')}
            style={({ pressed }) => [
              styles.createAgentCard,
              { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
              pressed && styles.pressed,
            ]}>
            <View style={[styles.createAgentIcon, { borderColor: TINTS.blue, backgroundColor: `${TINTS.blue}26` }]}>
              <Icon name="plus" size={20} color={TINTS.blue} />
            </View>
            <View style={styles.userInfo}>
              <View style={styles.agentTitleRow}>
                <ThemedText style={styles.username}>Create new agent</ThemedText>
                <Pill label="AI" color={TINTS.blue} />
              </View>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                Build a custom AI assistant you can chat with.
              </ThemedText>
            </View>
            <Icon name="chevron-right" size={18} color={theme.textSecondary} />
          </Pressable>

          {agents.length > 0 ? (
            <View style={styles.resultsSection}>
              <SectionLabel
                action={
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={managingAgents ? 'Done managing agents' : 'Manage agents'}
                    onPress={() => {
                      setManagingAgents((value) => !value);
                      setConfirmingAgentId(null);
                    }}
                    hitSlop={8}>
                    <ThemedText type="smallBold" themeColor="textSecondary">
                      {managingAgents ? 'Done' : 'Manage'}
                    </ThemedText>
                  </Pressable>
                }>
                Your agents
              </SectionLabel>
              <Group>
                {agents.map((agent) => {
                  const isBusy = openingUserId === agent.userId;
                  const confirming = confirmingAgentId === agent.userId;
                  return (
                    <Pressable
                      key={agent.userId}
                      accessibilityRole="button"
                      accessibilityLabel={
                        managingAgents ? `Delete ${agent.name}` : `Chat with ${agent.name}`
                      }
                      disabled={openingUserId !== null}
                      onPress={() =>
                        managingAgents ? handleDeleteAgent(agent) : handleSelectUser({ id: agent.userId })
                      }
                      style={({ pressed }) => [
                        styles.userRow,
                        (pressed || openingUserId !== null) && styles.pressed,
                      ]}>
                      <AgentAvatar color={agent.color} eyes={agent.eyes} size={46} />
                      <View style={styles.userInfo}>
                        <View style={styles.agentTitleRow}>
                          <ThemedText numberOfLines={1} style={styles.username}>
                            {agent.name}
                          </ThemedText>
                          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                            @{agent.handle}
                          </ThemedText>
                        </View>
                        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                          {agent.description || 'AI agent'}
                        </ThemedText>
                      </View>
                      {isBusy ? (
                        <ActivityIndicator size="small" color={theme.text} />
                      ) : managingAgents ? (
                        <View style={styles.manageActions}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`${agent.name}'s memory`}
                            hitSlop={8}
                            onPress={() =>
                              router.push({ pathname: '/agents/memory', params: { id: agent.userId } })
                            }>
                            <ThemedText type="smallBold" themeColor="textSecondary">
                              Memory
                            </ThemedText>
                          </Pressable>
                          <ThemedText type="smallBold" style={{ color: DANGER }}>
                            {confirming ? 'Tap to confirm' : 'Delete'}
                          </ThemedText>
                        </View>
                      ) : (
                        <Icon name="chevron-right" size={18} color={theme.textSecondary} />
                      )}
                    </Pressable>
                  );
                })}
              </Group>
              {managingAgents ? (
                <ThemedText type="small" themeColor="textSecondary" style={styles.hint}>
                  Deleting an agent also deletes its chat.
                </ThemedText>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {results.length > 0 ? (
        <View style={styles.resultsSection}>
          <SectionLabel>People</SectionLabel>
          <Group>
            {results.map((person) => {
              const isOpening = openingUserId === person.id;
              return (
                <Pressable
                  key={person.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Start chat with @${person.username}`}
                  disabled={openingUserId !== null}
                  onPress={() => handleSelectUser(person)}
                  style={({ pressed }) => [
                    styles.userRow,
                    (pressed || openingUserId !== null) && styles.pressed,
                  ]}>
                  <AvatarBadge
                    username={person.username}
                    imageUrl={person.avatarUrl}
                    size={46}
                  />
                  <View style={styles.userInfo}>
                    <ThemedText numberOfLines={1} style={styles.username}>
                      @{person.username}
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      Tap to message
                    </ThemedText>
                  </View>
                  {isOpening ? (
                    <ActivityIndicator size="small" color={theme.text} />
                  ) : (
                    <Icon name="chevron-right" size={18} color={theme.textSecondary} />
                  )}
                </Pressable>
              );
            })}
          </Group>
        </View>
      ) : canSearch && !searching && !error ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}>
          <ThemedText style={styles.emptyTitle}>No users found</ThemedText>
          <ThemedText type="small" themeColor="textSecondary" style={styles.emptySubtitle}>
            Check the spelling of the username or enter their full email address.
          </ThemedText>
        </View>
      ) : null}
    </SubPage>
  );
}

const styles = StyleSheet.create({
  searchSection: {
    gap: Spacing.two,
  },
  searchBox: {
    minHeight: 50,
    borderRadius: 16,
    borderWidth: 1.5,
    paddingRight: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
  },
  searchIconHit: {
    alignSelf: 'stretch',
    justifyContent: 'center',
    paddingLeft: Spacing.three,
    paddingRight: 10,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    fontSize: 16,
    lineHeight: 22,
    paddingVertical: 12,
    ...WebNoOutlineStyle,
  },
  searchTrailing: {
    marginLeft: 10,
  },
  clearButton: {
    marginLeft: 10,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  manageActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  hint: {
    paddingHorizontal: Spacing.one,
  },
  errorText: {
    color: DANGER,
    paddingHorizontal: Spacing.one,
  },
  resultsSection: {
    gap: Spacing.two + 2,
  },
  userRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
    minHeight: 70,
  },
  userInfo: {
    flex: 1,
    gap: 2,
  },
  createAgentCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
  },
  createAgentIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agentTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  username: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.7,
  },
  emptyCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.four,
    alignItems: 'center',
    gap: Spacing.one,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  emptySubtitle: {
    textAlign: 'center',
  },
});
