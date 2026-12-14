import { router, useFocusEffect } from 'expo-router';
import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AvatarBadge } from '@/components/avatar-badge';
import { Icon } from '@/components/icon';
import { DANGER, Group, SectionLabel, SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { type PeerUser, searchUsers } from '@/lib/chat-api';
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

  const handleSelectUser = async (peer: PeerUser) => {
    if (!session || openingUserId) return;
    setOpeningUserId(peer.id);
    setOpenError(null);
    try {
      const conversation = await openDirectChat(session, peer.id);
      router.replace({ pathname: '/chat/[id]', params: { id: conversation.id } });
    } catch (err) {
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
