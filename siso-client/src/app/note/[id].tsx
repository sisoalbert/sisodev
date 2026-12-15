import { router, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextInputSelectionChangeEvent,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { NoteSketchPad } from '@/components/note-sketch-pad';
import { type FormatAction, NoteToolbar } from '@/components/note-toolbar';
import { RichTextView } from '@/components/rich-text-view';
import { ThemedText } from '@/components/themed-text';
import { Fonts, MaxContentWidth, Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useContentWidth } from '@/hooks/use-content-width';
import { useSpen } from '@/hooks/use-spen';
import { useTheme } from '@/hooks/use-theme';
import { summariseNote } from '@/lib/ai-api';
import {
  getNote,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_NOTE_TITLE_LENGTH,
  updateNote,
} from '@/lib/notes-api';
import {
  cycleHeading,
  type EditResult,
  type Selection,
  toggleBullet,
  toggleInline,
} from '@/lib/rich-text';
import { useNotesStore } from '@/store/notes-store';

const AUTOSAVE_DELAY_MS = 700;

type SaveState = 'idle' | 'saving' | 'saved' | 'error';
type Mode = 'read' | 'edit' | 'draw';

const SAVE_LABEL: Record<SaveState, string> = {
  idle: '',
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Not saved. Retrying on next edit',
};

export default function NoteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const { session } = useSession();
  const applySaved = useNotesStore((state) => state.applySaved);
  const removeFromStore = useNotesStore((state) => state.remove);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<Mode>('read');
  // `selectionRef` tracks the caret; `forcedSelection` is passed to the input only briefly after a
  // toolbar edit, because a permanently controlled selection makes the caret jump while typing.
  const selectionRef = useRef<Selection>({ start: 0, end: 0 });
  const bodyRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [forcedSelection, setForcedSelection] = useState<Selection | null>(null);
  const [bodyHeight, setBodyHeight] = useState(320);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isSummarising, setIsSummarising] = useState(false);
  const [summariseError, setSummariseError] = useState<string | null>(null);

  const latest = useRef({ title, content });
  const saved = useRef({ title: '', content: '' });
  const loadedRef = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!session || !id) {
      return;
    }
    let cancelled = false;
    getNote(session, id)
      .then((note) => {
        if (cancelled) {
          return;
        }
        saved.current = { title: note.title, content: note.content };
        loadedRef.current = true;
        setTitle(note.title);
        setContent(note.content);
        setMode(note.content.trim() === '' ? 'edit' : 'read');
        setLoaded(true);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLoadError(e instanceof Error ? e.message : 'Could not load this note');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session, id]);

  /** Saves any unsaved edits. Calls are queued so saves never overlap or reorder. */
  const flush = useCallback((): Promise<void> => {
    if (!session || !id) {
      return Promise.resolve();
    }
    queue.current = queue.current.then(async () => {
      if (!loadedRef.current) {
        return;
      }
      const current = latest.current;
      const trimmedTitle = current.title.trim();
      const patch: { title?: string; content?: string } = {};
      if (trimmedTitle !== '' && trimmedTitle !== saved.current.title) {
        patch.title = trimmedTitle;
      }
      if (current.content !== saved.current.content) {
        patch.content = current.content;
      }
      if (patch.title === undefined && patch.content === undefined) {
        return;
      }

      setSaveState('saving');
      try {
        const note = await updateNote(session, id, patch);
        saved.current = { title: note.title, content: note.content };
        applySaved(note);
        setSaveState('saved');
      } catch {
        setSaveState('error');
      }
    });
    return queue.current;
  }, [session, id, applySaved]);

  const flushRef = useRef(flush);

  useEffect(() => {
    latest.current = { title, content };
    flushRef.current = flush;
  });

  useEffect(() => {
    if (!loaded) {
      return;
    }
    const timer = setTimeout(() => void flush(), AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [title, content, loaded, flush]);

  // Persist whatever is pending when leaving the screen.
  useEffect(() => () => void flushRef.current(), []);

  const handleBack = useCallback(async () => {
    await flush();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/notes');
    }
  }, [flush]);

  const applyEdit = useCallback((result: EditResult) => {
    setContent(result.text);
    selectionRef.current = result.selection;
    setForcedSelection(result.selection);
    // Tapping a toolbar button can blur the field (web); keep typing where the caret is.
    bodyRef.current?.focus();
  }, []);

  /**
   * The caret as the user sees it. On web, `onSelectionChange` only fires for `select` events,
   * not while typing or moving the caret, so read it straight from the textarea instead.
   */
  const readSelection = useCallback((): Selection => {
    const node = bodyRef.current as unknown as {
      selectionStart?: number;
      selectionEnd?: number;
    } | null;
    if (Platform.OS === 'web' && typeof node?.selectionStart === 'number') {
      return { start: node.selectionStart, end: node.selectionEnd ?? node.selectionStart };
    }
    return selectionRef.current;
  }, []);

  const handleFormat = useCallback(
    (action: FormatAction) => {
      const current = readSelection();
      switch (action) {
        case 'bold':
          applyEdit(toggleInline(content, current, '**'));
          break;
        case 'italic':
          applyEdit(toggleInline(content, current, '*'));
          break;
        case 'heading':
          applyEdit(cycleHeading(content, current));
          break;
        case 'bullet':
          applyEdit(toggleBullet(content, current));
          break;
      }
    },
    [content, applyEdit, readSelection]
  );

  const handleSelectionChange = useCallback(
    (event: TextInputSelectionChangeEvent) => {
      const next = event.nativeEvent.selection;
      selectionRef.current = next;
      setForcedSelection((forced) =>
        forced && forced.start === next.start && forced.end === next.end ? null : forced
      );
    },
    []
  );

  const handleSummarise = useCallback(async () => {
    if (!session || !id || isSummarising) {
      return;
    }
    const { title: currentTitle, content: currentContent } = latest.current;
    if (currentContent.trim() === '') {
      return;
    }

    setIsSummarising(true);
    setSummariseError(null);
    try {
      const { summary } = await summariseNote(session, {
        title: currentTitle.trim() || undefined,
        content: currentContent,
      });
      const summaryBlock = `## Summary\n${summary.trim()}`;
      const nextContent = `${summaryBlock}\n\n${latest.current.content}`.slice(
        0,
        MAX_NOTE_CONTENT_LENGTH
      );
      latest.current = { ...latest.current, content: nextContent };
      setContent(nextContent);
      void flush();
    } catch (e) {
      setSummariseError(e instanceof Error ? e.message : 'Could not summarise this note');
    } finally {
      setIsSummarising(false);
    }
  }, [session, id, isSummarising, flush]);

  const handleDelete = useCallback(async () => {
    if (!session || !id) {
      return;
    }
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setIsDeleting(true);
    setDeleteError(null);
    try {
      loadedRef.current = false; // nothing left to autosave
      await removeFromStore(session, id);
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/notes');
      }
    } catch (e) {
      loadedRef.current = true;
      setDeleteError(e instanceof Error ? e.message : 'Could not delete the note');
      setConfirmDelete(false);
      setIsDeleting(false);
    }
  }, [session, id, confirmDelete, removeFromStore]);

  const isEditing = mode === 'edit';
  const isDrawing = mode === 'draw';
  const showLabel = saveState === 'saving' || saveState === 'saved' || saveState === 'error';

  useSpen({
    enabled: loaded,
    onPenDetached: () => setMode('draw'),
  });

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: theme.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View
        style={[
          styles.header,
          {
            paddingTop: Math.max(insets.top, Spacing.three),
            paddingLeft: Math.max(Spacing.three, insets.left),
            paddingRight: Math.max(Spacing.three, insets.right),
            borderBottomColor: theme.backgroundSelected,
          },
        ]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={handleBack}
          style={({ pressed }) => [styles.iconButton, { borderColor: theme.text }, pressed && styles.pressed]}>
          <Icon name="arrow-left" size={20} color={theme.text} />
        </Pressable>

        <ThemedText
          accessibilityLiveRegion="polite"
          themeColor="textSecondary"
          type="small"
          style={[styles.saveLabel, saveState === 'error' && styles.errorText]}>
          {showLabel ? SAVE_LABEL[saveState] : ''}
        </ThemedText>

        {loaded ? (
          <View style={styles.headerActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Summarise note"
              disabled={isSummarising || isDrawing || content.trim() === ''}
              onPress={handleSummarise}
              style={({ pressed }) => [
                styles.modeButton,
                { borderColor: theme.text },
                (pressed || isSummarising || isDrawing || content.trim() === '') && styles.pressed,
              ]}>
              {isSummarising ? (
                <ActivityIndicator size="small" color={theme.text} />
              ) : (
                <ThemedText type="smallBold">Summarise</ThemedText>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isDrawing ? 'Exit S Pen drawing' : 'Draw with S Pen'}
              accessibilityState={{ selected: isDrawing }}
              onPress={() => setMode(isDrawing ? 'read' : 'draw')}
              style={({ pressed }) => [
                styles.modeButton,
                { borderColor: theme.text },
                isDrawing && { backgroundColor: theme.backgroundSelected },
                pressed && styles.pressed,
              ]}>
              <ThemedText type="smallBold">{isDrawing ? 'Done' : 'Draw'}</ThemedText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setMode(isEditing ? 'read' : 'edit')}
              style={({ pressed }) => [
                styles.modeButton,
                { borderColor: theme.text },
                isEditing && { backgroundColor: theme.backgroundSelected },
                pressed && styles.pressed,
              ]}>
              <ThemedText type="smallBold">{isEditing ? 'Done' : 'Edit'}</ThemedText>
            </Pressable>
          </View>
        ) : null}
      </View>

      {loadError ? (
        <View style={styles.centered}>
          <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
            {loadError}
          </ThemedText>
        </View>
      ) : !loaded ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.text} />
        </View>
      ) : (
        <>
          {isEditing ? (
            <View
              style={[
                styles.toolbarRow,
                contentWidth !== undefined && { width: contentWidth },
                {
                  paddingLeft: Math.max(Spacing.four, insets.left),
                  paddingRight: Math.max(Spacing.four, insets.right),
                },
              ]}>
              <NoteToolbar onAction={handleFormat} />
            </View>
          ) : null}

          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              styles.scrollContent,
              contentWidth !== undefined && { width: contentWidth },
              {
                paddingBottom: Spacing.four + insets.bottom,
                paddingLeft: Math.max(Spacing.four, insets.left),
                paddingRight: Math.max(Spacing.four, insets.right),
              },
            ]}>
            <View
              style={[
                styles.page,
                { borderColor: theme.text, backgroundColor: theme.backgroundElement },
              ]}>
              {isDrawing ? (
                <NoteSketchPad />
              ) : isEditing ? (
                <TextInput
                  accessibilityLabel="Note title"
                  value={title}
                  onChangeText={setTitle}
                  onBlur={() => title.trim() === '' && setTitle(saved.current.title)}
                  maxLength={MAX_NOTE_TITLE_LENGTH}
                  placeholder="Title"
                  selectTextOnFocus
                  placeholderTextColor={theme.textSecondary}
                  returnKeyType="done"
                  style={[styles.titleInput, { color: theme.text }]}
                />
              ) : (
                <ThemedText accessibilityRole="header" style={styles.titleText}>
                  {title}
                </ThemedText>
              )}
              <View style={[styles.rule, { backgroundColor: theme.textSecondary }]} />

              {isDrawing ? (
                <NoteSketchPad />
              ) : isEditing ? (
                <TextInput
                  ref={bodyRef}
                  accessibilityLabel="Note content"
                  value={content}
                  onChangeText={(text) => {
                    setForcedSelection(null);
                    setContent(text);
                  }}
                  selection={forcedSelection ?? undefined}
                  onSelectionChange={handleSelectionChange}
                  onContentSizeChange={(e) => setBodyHeight(e.nativeEvent.contentSize.height)}
                  maxLength={MAX_NOTE_CONTENT_LENGTH}
                  multiline
                  scrollEnabled={false}
                  autoFocus={content === ''}
                  textAlignVertical="top"
                  placeholder="Start writing…"
                  placeholderTextColor={theme.textSecondary}
                  style={[styles.bodyInput, { color: theme.text, height: Math.max(320, bodyHeight) }]}
                />
              ) : content.trim() === '' ? (
                <ThemedText themeColor="textSecondary">This page is empty. Tap Edit to write.</ThemedText>
              ) : (
                <RichTextView content={content} />
              )}
            </View>

            {summariseError ? (
              <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
                {summariseError}
              </ThemedText>
            ) : null}

            {deleteError ? (
              <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
                {deleteError}
              </ThemedText>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={isDeleting}
              onPress={handleDelete}
              style={({ pressed }) => [
                styles.deleteButton,
                confirmDelete && styles.deleteButtonConfirm,
                (pressed || isDeleting) && styles.pressed,
              ]}>
              {isDeleting ? (
                <ActivityIndicator color="#e5484d" />
              ) : (
                <ThemedText type="smallBold" style={confirmDelete ? styles.deleteLabelConfirm : styles.errorText}>
                  {confirmDelete ? 'Tap again to delete this note' : 'Delete note'}
                </ThemedText>
              )}
            </Pressable>
          </ScrollView>
        </>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
  },
  header: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  modeButton: {
    height: 40,
    minWidth: 64,
    borderRadius: 20,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
  },
  saveLabel: {
    flex: 1,
    textAlign: 'center',
    fontWeight: '400',
  },
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: '#e5484d',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  toolbarRow: {
    width: '100%',
    maxWidth: MaxContentWidth,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
  },
  scrollContent: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    gap: Spacing.three,
  },
  page: {
    borderWidth: 1.5,
    borderRadius: 14,
    padding: Spacing.four,
    gap: Spacing.three,
    minHeight: 420,
  },
  titleInput: {
    fontFamily: Fonts.serif,
    fontSize: 30,
    lineHeight: 38,
    fontWeight: '700',
    padding: 0,
    ...WebNoOutlineStyle,
  },
  titleText: {
    fontFamily: Fonts.serif,
    fontSize: 30,
    lineHeight: 38,
    fontWeight: '700',
  },
  rule: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
  },
  bodyInput: {
    fontFamily: Fonts.serif,
    fontSize: 17,
    lineHeight: 26,
    padding: 0,
    ...WebNoOutlineStyle,
  },
  deleteButton: {
    alignSelf: 'center',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  deleteButtonConfirm: {
    backgroundColor: '#e5484d',
    borderColor: '#e5484d',
  },
  deleteLabelConfirm: {
    color: '#ffffff',
  },
});
