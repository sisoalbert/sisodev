import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { previewText } from '@/lib/canvas-note';
import { useNotesStore } from '@/store/notes-store';

const SPINE_COLORS = ['#3c87f7', '#e5484d', '#30a46c', '#f5a524', '#8e4ec6', '#12a594'];

function spineColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return SPINE_COLORS[hash % SPINE_COLORS.length];
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function NotesScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const contentWidth = useContentWidth();
  const { session } = useSession();
  const { notes, status, error, load, create } = useNotesStore();
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    if (session) {
      void load(session);
    }
  }, [session, load]);

  const handleRefresh = useCallback(async () => {
    if (!session) {
      return;
    }
    setIsRefreshing(true);
    await load(session);
    setIsRefreshing(false);
  }, [session, load]);

  const handleCreate = useCallback(async () => {
    if (!session || isCreating) {
      return;
    }
    setIsCreating(true);
    setCreateError(null);
    try {
      const note = await create(session);
      router.push({ pathname: '/note/[id]', params: { id: note.id, isNew: '1' } });
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : 'Could not create the note');
    } finally {
      setIsCreating(false);
    }
  }, [session, isCreating, create]);

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />}
      contentContainerStyle={[
        styles.contentContainer,
        contentWidth !== undefined && { width: contentWidth },
        // Explicit insets work on iOS, Android (edge-to-edge) and web; `contentInsetAdjustmentBehavior` is iOS-only.
        {
          paddingTop: insets.top + Spacing.three,
          paddingBottom: 108 + insets.bottom,
          paddingLeft: Math.max(Spacing.four, insets.left),
          paddingRight: Math.max(Spacing.four, insets.right),
        },
      ]}>
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <ThemedText type="title" style={styles.title}>
            Notes
          </ThemedText>
          <ThemedText themeColor="textSecondary">Your pages, all in one place.</ThemedText>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New note"
          disabled={isCreating}
          onPress={handleCreate}
          style={({ pressed }) => [
            styles.addButton,
            { borderColor: theme.text },
            (pressed || isCreating) && styles.pressed,
          ]}>
          {isCreating ? (
            <ActivityIndicator color={theme.text} />
          ) : (
            <Icon name="plus" size={20} color={theme.text} />
          )}
        </Pressable>
      </View>

      {createError ? (
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          {createError}
        </ThemedText>
      ) : null}

      {status === 'loading' && notes.length === 0 ? (
        <ActivityIndicator color={theme.text} style={styles.centered} />
      ) : null}

      {status === 'error' && notes.length === 0 ? (
        <View style={styles.centered}>
          <ThemedText type="small" style={styles.errorText}>
            {error ?? 'Could not load your notes'}
          </ThemedText>
          <Pressable
            accessibilityRole="button"
            onPress={() => session && load(session)}
            style={[styles.retryButton, { borderColor: theme.text }]}>
            <ThemedText type="smallBold">Try again</ThemedText>
          </Pressable>
        </View>
      ) : null}

      {status === 'ready' && notes.length === 0 ? (
        <View style={[styles.empty, { borderColor: theme.textSecondary }]}>
          <ThemedText type="smallBold">No notes yet</ThemedText>
          <ThemedText themeColor="textSecondary" type="small">
            Tap + to start your first page.
          </ThemedText>
        </View>
      ) : null}

      <View style={styles.grid}>
        {notes.map((note) => {
          const preview = previewText(note.preview, note.format);
          return (
            <Pressable
              key={note.id}
              accessibilityRole="button"
              accessibilityLabel={`Open note ${note.title}`}
              onPress={() => router.push({ pathname: '/note/[id]', params: { id: note.id } })}
              style={({ pressed }) => [
                styles.book,
                { borderColor: theme.text, backgroundColor: theme.backgroundElement },
                pressed && styles.pressed,
              ]}>
              <View style={[styles.spine, { backgroundColor: spineColor(note.id) }]} />
              <View style={styles.cover}>
                <ThemedText numberOfLines={3} style={styles.bookTitle}>
                  {note.title}
                </ThemedText>
                {preview ? (
                  <ThemedText numberOfLines={4} themeColor="textSecondary" style={styles.bookPreview}>
                    {preview}
                  </ThemedText>
                ) : null}
                <ThemedText themeColor="textSecondary" style={styles.bookDate}>
                  {formatDate(note.updatedAt)}
                </ThemedText>
              </View>
            </Pressable>
          );
        })}
      </View>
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
    paddingBottom: 108,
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
    gap: Spacing.two,
  },
  title: {
    fontSize: 40,
    lineHeight: 44,
  },
  addButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.65,
  },
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.five,
  },
  errorText: {
    color: '#e5484d',
  },
  retryButton: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  empty: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: 14,
    padding: Spacing.four,
    gap: Spacing.one,
    alignItems: 'center',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three,
  },
  book: {
    width: '47.5%',
    minHeight: 190,
    flexDirection: 'row',
    borderWidth: 1.5,
    borderRadius: 12,
    overflow: 'hidden',
  },
  spine: {
    width: 12,
  },
  cover: {
    flex: 1,
    padding: Spacing.three,
    gap: Spacing.two,
    justifyContent: 'space-between',
  },
  bookTitle: {
    fontFamily: Fonts.serif,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
  },
  bookPreview: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '400',
  },
  bookDate: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
});
