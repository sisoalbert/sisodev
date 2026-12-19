import { router } from 'expo-router';
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AvatarBadge } from '@/components/avatar-badge';
import { Icon } from '@/components/icon';
import { DANGER, Group, Pill, SectionLabel, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { type PeerUser, searchUsers } from '@/lib/chat-api';
import { useChatStore } from '@/store/chat-store';

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isSameDay) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) {
    return 'Yesterday';
  }

  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function MessageScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const contentWidth = useContentWidth();
  const { session, user } = useSession();

  const conversations = useChatStore((state) => state.conversations);
  const status = useChatStore((state) => state.conversationsStatus);
  const error = useChatStore((state) => state.conversationsError);
  const loadConversations = useChatStore((state) => state.loadConversations);
  const openDirectChat = useChatStore((state) => state.openDirectChat);

  const searchInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [query, setQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [peopleSearch, setPeopleSearch] = useState<{ query: string; users: PeerUser[] }>({
    query: '',
    users: [],
  });
  const [openingUserId, setOpeningUserId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const strippedQuery = normalizedQuery.startsWith('@')
    ? normalizedQuery.slice(1)
    : normalizedQuery;

  const canSearchDirectory = normalizedQuery.includes('@')
    ? normalizedQuery.indexOf('@') > 0 || strippedQuery.length >= 2
    : strippedQuery.length >= 2;

  const filteredConversations = useMemo(() => {
    if (!strippedQuery) {
      return conversations;
    }
    return conversations.filter((conv) => {
      const matchesUsername =
        conv.peer.username.toLowerCase().includes(strippedQuery) ||
        (conv.peer.agent?.name.toLowerCase().includes(strippedQuery) ?? false);
      const matchesMessage =
        conv.lastMessage?.text.toLowerCase().includes(normalizedQuery) ?? false;
      return matchesUsername || matchesMessage;
    });
  }, [conversations, strippedQuery, normalizedQuery]);

  // Also search the user directory directly from the Message tab search bar.
  useEffect(() => {
    if (!session || !canSearchDirectory) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      searchUsers(session, trimmedQuery)
        .then((users) => {
          if (cancelled) return;
          setPeopleSearch({ query: trimmedQuery, users });
        })
        .catch(() => {
          if (cancelled) return;
          setPeopleSearch({ query: trimmedQuery, users: [] });
        });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [session, trimmedQuery, canSearchDirectory]);

  const searchingPeople = Boolean(
    session && canSearchDirectory && peopleSearch.query !== trimmedQuery
  );

  const existingPeerIds = useMemo(
    () => new Set(filteredConversations.map((conv) => conv.peer.id)),
    [filteredConversations]
  );

  const discoverablePeople = useMemo(() => {
    if (!canSearchDirectory || peopleSearch.query !== trimmedQuery) {
      return [];
    }
    return peopleSearch.users.filter((person) => !existingPeerIds.has(person.id));
  }, [canSearchDirectory, peopleSearch, trimmedQuery, existingPeerIds]);

  const handleRefresh = useCallback(async () => {
    if (!session) return;
    setIsRefreshing(true);
    await loadConversations(session);
    setIsRefreshing(false);
  }, [session, loadConversations]);

  const handleStartDirectChat = useCallback(
    async (peer: PeerUser) => {
      if (!session || openingUserId) return;
      setOpeningUserId(peer.id);
      setActionError(null);
      try {
        const conversation = await openDirectChat(session, peer.id);
        setQuery('');
        router.push({ pathname: '/chat/[id]', params: { id: conversation.id } });
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Could not open chat.');
      } finally {
        setOpeningUserId(null);
      }
    },
    [session, openingUserId, openDirectChat]
  );

  const showInitialLoading = status === 'loading' && conversations.length === 0;
  const showError = status === 'error' && conversations.length === 0;
  const showEmptyInbox =
    !trimmedQuery && status === 'ready' && conversations.length === 0;
  const showEmptySearch =
    Boolean(trimmedQuery) &&
    !searchingPeople &&
    filteredConversations.length === 0 &&
    discoverablePeople.length === 0;

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />}
      contentContainerStyle={[
        styles.contentContainer,
        contentWidth !== undefined && { width: contentWidth },
        {
          paddingTop: insets.top + Spacing.three,
          paddingBottom: 108 + insets.bottom,
          paddingLeft: Math.max(Spacing.four, insets.left),
          paddingRight: Math.max(Spacing.four, insets.right),
        },
      ]}>
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <ThemedText accessibilityRole="header" type="title" style={styles.title}>
            Messages
          </ThemedText>
          <ThemedText themeColor="textSecondary">Direct chats in real time.</ThemedText>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New chat"
          onPress={() => router.push('/new-chat')}
          style={({ pressed }) => [
            styles.addButton,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
            pressed && styles.pressed,
          ]}>
          <Icon name="plus" size={20} color={theme.text} />
        </Pressable>
      </View>

      <View
        style={[
          styles.searchPill,
          {
            backgroundColor: theme.backgroundElement,
            borderColor: searchFocused ? theme.textSecondary : theme.backgroundSelected,
          },
        ]}>
        <Pressable
          accessible={false}
          tabIndex={-1}
          onPress={() => searchInputRef.current?.focus()}
          style={[styles.searchIconHit, WebNoOutlineStyle]}>
          <Icon name="search" size={18} color={theme.textSecondary} />
        </Pressable>
        <TextInput
          ref={searchInputRef}
          value={query}
          onChangeText={setQuery}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          placeholder="Search chats, @username, or email"
          placeholderTextColor={theme.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          {...(Platform.OS === 'web'
            ? { blurOnSubmit: false }
            : { submitBehavior: 'submit' as const })}
          accessibilityLabel="Search chats or find people"
          style={[styles.searchInput, { color: theme.text }]}
        />
        {searchingPeople ? (
          <ActivityIndicator size="small" color={theme.textSecondary} style={styles.searchTrailing} />
        ) : query.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            onPress={() => {
              setQuery('');
              searchInputRef.current?.focus();
            }}
            hitSlop={8}
            style={({ pressed }) => [styles.searchTrailing, pressed && styles.pressed]}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              Clear
            </ThemedText>
          </Pressable>
        ) : null}
      </View>

      {actionError ? (
        <ThemedText type="small" accessibilityRole="alert" style={styles.errorText}>
          {actionError}
        </ThemedText>
      ) : null}

      {showInitialLoading ? (
        <ActivityIndicator color={theme.text} style={styles.centered} />
      ) : null}

      {showError ? (
        <View style={styles.centered}>
          <ThemedText type="small" style={styles.errorText}>
            {error ?? 'Could not load your chats.'}
          </ThemedText>
          <Pressable
            accessibilityRole="button"
            onPress={() => session && loadConversations(session)}
            style={({ pressed }) => [
              styles.retryButton,
              { borderColor: theme.text },
              pressed && styles.pressed,
            ]}>
            <ThemedText type="smallBold">Try again</ThemedText>
          </Pressable>
        </View>
      ) : null}

      {showEmptyInbox ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}>
          <ThemedText style={styles.emptyTitle}>No conversations yet</ThemedText>
          <ThemedText type="small" themeColor="textSecondary" style={styles.emptySubtitle}>
            Find someone by their username or email address to start chatting.
          </ThemedText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Start a chat"
            onPress={() => router.push('/new-chat')}
            style={({ pressed }) => [
              styles.emptyCta,
              { backgroundColor: theme.text },
              pressed && styles.pressed,
            ]}>
            <ThemedText style={[styles.emptyCtaLabel, { color: theme.background }]}>
              Start a chat
            </ThemedText>
          </Pressable>
        </View>
      ) : null}

      {filteredConversations.length > 0 ? (
        <View style={styles.section}>
          {trimmedQuery ? <SectionLabel>Chats</SectionLabel> : null}
          <Group>
            {filteredConversations.map((conv) => {
              const last = conv.lastMessage;
              const isMine = last !== null && last.senderId === user?.id;
              const isReadByPeer = isMine && last !== null && last.seq <= conv.peerReadSeq;
              const timeLabel = formatTimestamp(last?.createdAt ?? conv.createdAt);

              return (
                <Pressable
                  key={conv.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Open chat with @${conv.peer.username}`}
                  onPress={() =>
                    router.push({ pathname: '/chat/[id]', params: { id: conv.id } })
                  }
                  style={({ pressed }) => [styles.chatRow, pressed && styles.pressed]}>
                  <AvatarBadge
                    username={conv.peer.username}
                    imageUrl={conv.peer.avatarUrl}
                    agent={conv.peer.agent}
                    size={50}
                  />
                  <View style={styles.chatBody}>
                    <View style={styles.chatTopLine}>
                      <ThemedText numberOfLines={1} style={styles.peerName}>
                        {conv.peer.agent ? conv.peer.agent.name : `@${conv.peer.username}`}
                      </ThemedText>
                      {conv.peer.agent ? (
                        <Pill label="AI" color={TINTS.blue} />
                      ) : null}
                      {timeLabel ? (
                        <ThemedText
                          type="small"
                          themeColor={conv.unreadCount > 0 ? undefined : 'textSecondary'}
                          style={[
                            styles.timeLabel,
                            conv.unreadCount > 0 && { color: TINTS.blue, fontWeight: '600' },
                          ]}>
                          {timeLabel}
                        </ThemedText>
                      ) : null}
                    </View>

                    <View style={styles.chatBottomLine}>
                      <View style={styles.previewRow}>
                        {isMine ? (
                          <ThemedText
                            type="small"
                            style={[
                              styles.tickText,
                              { color: isReadByPeer ? TINTS.blue : theme.textSecondary },
                            ]}>
                            {isReadByPeer ? '✓✓' : '✓'}
                          </ThemedText>
                        ) : null}
                        <ThemedText
                          numberOfLines={1}
                          type="small"
                          themeColor={conv.unreadCount > 0 ? undefined : 'textSecondary'}
                          style={[
                            styles.previewText,
                            conv.unreadCount > 0 && styles.unreadPreviewText,
                          ]}>
                          {last ? (isMine ? `You: ${last.text}` : last.text) : 'No messages yet'}
                        </ThemedText>
                      </View>

                      {conv.unreadCount > 0 ? (
                        <View style={[styles.unreadBadge, { backgroundColor: TINTS.blue }]}>
                          <ThemedText style={styles.unreadBadgeLabel}>
                            {conv.unreadCount > 99 ? '99+' : String(conv.unreadCount)}
                          </ThemedText>
                        </View>
                      ) : null}
                    </View>
                  </View>
                </Pressable>
              );
            })}
          </Group>
        </View>
      ) : null}

      {discoverablePeople.length > 0 ? (
        <View style={styles.section}>
          <SectionLabel>People</SectionLabel>
          <Group>
            {discoverablePeople.map((person) => {
              const isOpening = openingUserId === person.id;
              return (
                <Pressable
                  key={person.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Start chat with @${person.username}`}
                  disabled={openingUserId !== null}
                  onPress={() => handleStartDirectChat(person)}
                  style={({ pressed }) => [
                    styles.chatRow,
                    (pressed || openingUserId !== null) && styles.pressed,
                  ]}>
                  <AvatarBadge
                    username={person.username}
                    imageUrl={person.avatarUrl}
                    size={46}
                  />
                  <View style={styles.chatBody}>
                    <ThemedText numberOfLines={1} style={styles.peerName}>
                      @{person.username}
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      Start a new chat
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
      ) : null}

      {showEmptySearch ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}>
          <ThemedText style={styles.emptyTitle}>No matches</ThemedText>
          <ThemedText type="small" themeColor="textSecondary" style={styles.emptySubtitle}>
            Try another username prefix or enter someone’s full email address.
          </ThemedText>
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  contentContainer: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    gap: Spacing.three,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  headerText: {
    flex: 1,
    gap: Spacing.one,
  },
  title: {
    fontSize: 40,
    lineHeight: 44,
  },
  addButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.7,
  },
  searchPill: {
    minHeight: 46,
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
    paddingVertical: 10,
    ...WebNoOutlineStyle,
  },
  searchTrailing: {
    marginLeft: 10,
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
  emptyCard: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.four,
    alignItems: 'center',
    gap: Spacing.two,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  emptySubtitle: {
    textAlign: 'center',
    lineHeight: 20,
  },
  emptyCta: {
    marginTop: Spacing.one,
    height: 44,
    paddingHorizontal: Spacing.four,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCtaLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  section: {
    gap: Spacing.two,
  },
  chatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
    minHeight: 74,
  },
  chatBody: {
    flex: 1,
    gap: 4,
  },
  chatTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  peerName: {
    flex: 1,
    fontSize: 16,
    lineHeight: 21,
    fontWeight: '600',
  },
  timeLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  chatBottomLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  previewRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tickText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  previewText: {
    flex: 1,
    lineHeight: 19,
  },
  unreadPreviewText: {
    fontWeight: '600',
  },
  unreadBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadBadgeLabel: {
    color: '#ffffff',
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
});
