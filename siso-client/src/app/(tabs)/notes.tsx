import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentAvatar } from '@/components/agent-avatar';
import { HeaderAddButton } from '@/components/header-add-button';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { previewText } from '@/lib/canvas-note';
import type { AgentNoteSummary } from '@/lib/agent-notes-api';
import { AGENT_COLORS } from '@/lib/frog';
import { haptic } from '@/lib/haptics';
import { markdownPreview } from '@/lib/markdown-text';
import { useAgentNotesStore } from '@/store/agent-notes-store';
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

/** The cover of a note an agent wrote: tinted in the agent's color, with its frog and name. */
function AgentNoteBook({ note }: { note: AgentNoteSummary }) {
  const theme = useTheme();
  const color = AGENT_COLORS[note.agent.color] ?? AGENT_COLORS.blue;
  const preview = markdownPreview(note.preview);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open agent note ${note.title}, by ${note.agent.name}`}
      onPress={() => router.push({ pathname: '/agents/note', params: { id: note.id } })}
      style={({ pressed }) => [
        styles.book,
        { borderColor: color, backgroundColor: theme.backgroundElement },
        pressed && styles.pressed,
      ]}>
      <View style={[styles.spine, { backgroundColor: color }]} />
      <View style={[styles.cover, { backgroundColor: `${color}1F` }]}>
        <View style={styles.agentRow}>
          <AgentAvatar color={note.agent.color} eyes={note.agent.eyes} size={30} />
          <ThemedText numberOfLines={1} style={styles.agentName}>
            {note.agent.name}
          </ThemedText>
        </View>
        <ThemedText numberOfLines={3} style={styles.bookTitle}>
          {note.title}
        </ThemedText>
        {preview ? (
          <ThemedText numberOfLines={3} themeColor="textSecondary" style={styles.bookPreview}>
            {preview}
          </ThemedText>
        ) : null}
        <ThemedText themeColor="textSecondary" style={styles.bookDate}>
          {formatDate(note.updatedAt)}
        </ThemedText>
      </View>
    </Pressable>
  );
}

export default function NotesScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const contentWidth = useContentWidth();
  const { session } = useSession();
  const { notes, status, error, load, create } = useNotesStore();
  const { notes: agentNotes, error: agentNotesError, loaded: agentNotesLoaded, load: loadAgentNotes } =
    useAgentNotesStore();
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // On every focus: an agent may have written or changed a note while you chatted with it.
  useFocusEffect(
    useCallback(() => {
      if (session) {
        void load(session);
        void loadAgentNotes(session);
      }
    }, [session, load, loadAgentNotes])
  );

  /** Your notes and your agents' notes together, latest first. */
  const books = useMemo(
    () =>
      [
        ...notes.map((note) => ({ kind: 'own' as const, note })),
        ...agentNotes.map((note) => ({ kind: 'agent' as const, note })),
      ].sort((a, b) => b.note.updatedAt.localeCompare(a.note.updatedAt)),
    [notes, agentNotes]
  );

  const handleRefresh = useCallback(async () => {
    if (!session) {
      return;
    }
    haptic('tap');
    setIsRefreshing(true);
    await Promise.all([load(session), loadAgentNotes(session)]);
    setIsRefreshing(false);
  }, [session, load, loadAgentNotes]);

  const handleCreate = useCallback(async () => {
    if (!session || isCreating) {
      return;
    }
    setIsCreating(true);
    setCreateError(null);
    try {
      const note = await create(session);
      haptic('success');
      router.push({ pathname: '/note/[id]', params: { id: note.id, isNew: '1' } });
    } catch (e) {
      haptic('error');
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
        <HeaderAddButton accessibilityLabel="New note" busy={isCreating} onPress={handleCreate} />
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

      {agentNotesError ? (
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          {`Could not load your agents' notes.`}
        </ThemedText>
      ) : null}

      {status === 'ready' && agentNotesLoaded && !agentNotesError && books.length === 0 ? (
        <View style={[styles.empty, { borderColor: theme.textSecondary }]}>
          <ThemedText type="smallBold">No notes yet</ThemedText>
          <ThemedText themeColor="textSecondary" type="small">
            Tap + to start your first page, or ask an agent to save something as a note.
          </ThemedText>
        </View>
      ) : null}

      <View style={styles.grid}>
        {books.map((book) => {
          if (book.kind === 'agent') {
            return <AgentNoteBook key={`agent-${book.note.id}`} note={book.note} />;
          }
          const { note } = book;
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
  agentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  agentName: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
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
