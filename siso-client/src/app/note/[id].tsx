import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NoteHeader } from '@/components/notes/note-header';
import { NoteIcon } from '@/components/notes/note-icons';
import { type NotePageListHandle, NotePageList } from '@/components/notes/note-page-list';
import { type NoteTool, NoteSideToolbar } from '@/components/notes/note-side-toolbar';
import { PageSorterModal } from '@/components/notes/page-sorter-modal';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useNoteEngine } from '@/hooks/use-note-engine';
import { useTheme } from '@/hooks/use-theme';
import { summariseNote } from '@/lib/ai-api';
import {
  addPage,
  addStroke,
  CANVAS_FORMAT,
  type CanvasNotePayload,
  createEmptyDoc,
  createPage,
  docPlainText,
  INK_COLORS,
  MAX_PAGES,
  movePage,
  type NotePage,
  type PageInsertPosition,
  parseNoteContent,
  removePage,
  removeStrokes,
  serializeDoc,
  setInsertDefault,
  setPageText,
  type Stroke,
} from '@/lib/canvas-note';
import {
  getNote,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_SUMMARY_INPUT_LENGTH,
  type NoteInput,
  updateNote,
} from '@/lib/notes-api';
import { useNotesStore } from '@/store/notes-store';

const AUTOSAVE_DELAY_MS = 700;
/** Consecutive typing on one page within this window is a single undo step. */
const TEXT_UNDO_WINDOW_MS = 1200;
const MAX_HISTORY = 100;
const COMPACT_TOOLBAR_BREAKPOINT = 768;

type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'tooLarge';

const SAVE_LABEL: Record<SaveState, string> = {
  idle: '',
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Not saved. Retrying on next edit',
  tooLarge: 'Too large to save. Remove some ink or pages',
};

/** A document state to return to, and the page the change touched (to bring it into view). */
type HistoryEntry = { doc: CanvasNotePayload; pageId: string | null };
type History = { past: HistoryEntry[]; future: HistoryEntry[] };
type ChangeKind = 'text' | 'edit' | 'setting';

export default function NoteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const theme = useTheme();
  const isCompactToolbar = windowWidth > 0 && windowWidth < COMPACT_TOOLBAR_BREAKPOINT;
  const { session } = useSession();
  const applySaved = useNotesStore((state) => state.applySaved);
  const removeFromStore = useNotesStore((state) => state.remove);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState('');
  const [doc, setDoc] = useState<CanvasNotePayload>(createEmptyDoc);
  const [history, setHistory] = useState<History>({ past: [], future: [] });
  const [activePageId, setActivePageId] = useState<string | null>(null);
  /** `null` until the user picks a tool: then the S Pen state decides (see `tool`). */
  const [toolChoice, setToolChoice] = useState<NoteTool | null>(null);
  const [color, setColor] = useState<string>(INK_COLORS[0].value);
  const [readMode, setReadMode] = useState(false);
  const [sorterOpen, setSorterOpen] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [isDeleting, setIsDeleting] = useState(false);
  const [isSummarising, setIsSummarising] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const listRef = useRef<NotePageListHandle>(null);
  const docRef = useRef(doc);
  const lastTextEdit = useRef<{ pageId: string; at: number } | null>(null);
  const latest = useRef({ title, doc });
  /** What the server has: the title, and the document object last loaded or saved. */
  const saved = useRef<{ title: string; doc: CanvasNotePayload | null }>({ title: '', doc: null });
  const loadedRef = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const { engine, spen } = useNoteEngine({
    enabled: loaded,
    onPenDetached: () => {
      setReadMode(false);
      setToolChoice('pen');
    },
    // The S Pen side button cycles the ink, as in Samsung Notes.
    onPenButton: () =>
      setColor((current) => {
        const index = INK_COLORS.findIndex((ink) => ink.value === current);
        return INK_COLORS[(index + 1) % INK_COLORS.length].value;
      }),
  });
  const tool: NoteTool =
    toolChoice ?? (engine === 'spen' && spen.insertionState === 'detached' ? 'pen' : 'keyboard');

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
        const parsed = parseNoteContent(note.content, note.format);
        saved.current = { title: note.title, doc: parsed };
        docRef.current = parsed;
        loadedRef.current = true;
        setTitle(note.title);
        setDoc(parsed);
        setActivePageId(parsed.pages[0]?.id ?? null);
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
      const patch: NoteInput = {};
      if (trimmedTitle !== '' && trimmedTitle !== saved.current.title) {
        patch.title = trimmedTitle;
      }
      let tooLarge = false;
      if (current.doc !== saved.current.doc) {
        const content = serializeDoc(current.doc);
        if (content.length > MAX_NOTE_CONTENT_LENGTH) {
          tooLarge = true;
        } else {
          patch.content = content;
          patch.format = CANVAS_FORMAT;
        }
      }
      if (patch.title === undefined && patch.content === undefined) {
        if (tooLarge) {
          setSaveState('tooLarge');
        }
        return;
      }

      setSaveState('saving');
      try {
        const note = await updateNote(session, id, patch);
        saved.current = {
          title: note.title,
          doc: patch.content !== undefined ? current.doc : saved.current.doc,
        };
        applySaved(note);
        setSaveState(tooLarge ? 'tooLarge' : 'saved');
      } catch {
        setSaveState('error');
      }
    });
    return queue.current;
  }, [session, id, applySaved]);

  const flushRef = useRef(flush);

  useEffect(() => {
    latest.current = { title, doc };
    flushRef.current = flush;
  });

  useEffect(() => {
    if (!loaded) {
      return;
    }
    const timer = setTimeout(() => void flush(), AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [title, doc, loaded, flush]);

  // Persist whatever is pending when leaving the screen.
  useEffect(() => () => void flushRef.current(), []);

  /**
   * Applies an edit to the document and records the previous state for undo. Typing on the
   * same page in quick succession folds into one undo step; settings are not undoable.
   */
  const change = useCallback(
    (pageId: string | null, update: (current: CanvasNotePayload) => CanvasNotePayload, kind: ChangeKind) => {
      const previous = docRef.current;
      const next = update(previous);
      if (next === previous) {
        return;
      }
      const now = Date.now();
      const last = lastTextEdit.current;
      const folds =
        kind === 'text' && last !== null && last.pageId === pageId && now - last.at < TEXT_UNDO_WINDOW_MS;
      lastTextEdit.current = kind === 'text' && pageId ? { pageId, at: now } : null;
      if (kind !== 'setting' && !folds) {
        setHistory((h) => ({
          past: [...h.past.slice(-(MAX_HISTORY - 1)), { doc: previous, pageId }],
          future: [],
        }));
      }
      docRef.current = next;
      setDoc(next);
    },
    []
  );

  const restore = useCallback((entry: HistoryEntry) => {
    lastTextEdit.current = null;
    docRef.current = entry.doc;
    setDoc(entry.doc);
    if (entry.pageId && entry.doc.pages.some((page) => page.id === entry.pageId)) {
      setActivePageId(entry.pageId);
      listRef.current?.scrollToPage(entry.pageId);
    }
  }, []);

  const undo = useCallback(() => {
    const entry = history.past[history.past.length - 1];
    if (!entry) {
      return;
    }
    setHistory({
      past: history.past.slice(0, -1),
      future: [...history.future, { doc: docRef.current, pageId: entry.pageId }],
    });
    restore(entry);
  }, [history, restore]);

  const redo = useCallback(() => {
    const entry = history.future[history.future.length - 1];
    if (!entry) {
      return;
    }
    setHistory({
      past: [...history.past, { doc: docRef.current, pageId: entry.pageId }],
      future: history.future.slice(0, -1),
    });
    restore(entry);
  }, [history, restore]);

  // Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y on web, outside text fields (they have their own).
  const shortcuts = useRef({ undo, redo });
  useEffect(() => {
    shortcuts.current = { undo, redo };
  });
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          shortcuts.current.redo();
        } else {
          shortcuts.current.undo();
        }
      } else if (key === 'y') {
        event.preventDefault();
        shortcuts.current.redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // --- Page edits ---

  const handleTextChange = useCallback(
    (pageId: string, text: string) => change(pageId, (d) => setPageText(d, pageId, text), 'text'),
    [change]
  );

  const handleStrokeComplete = useCallback(
    (pageId: string, stroke: Stroke) => change(pageId, (d) => addStroke(d, pageId, stroke), 'edit'),
    [change]
  );

  const handleErase = useCallback(
    (pageId: string, strokeIds: ReadonlySet<string>) =>
      change(pageId, (d) => removeStrokes(d, pageId, strokeIds), 'edit'),
    [change]
  );

  const insertPage = useCallback(
    (position: PageInsertPosition, page: NotePage = createPage()) => {
      if (docRef.current.pages.length >= MAX_PAGES) {
        setNotice(`A note can have at most ${MAX_PAGES} pages`);
        return;
      }
      change(page.id, (d) => addPage(d, position, page), 'edit');
      setActivePageId(page.id);
      listRef.current?.scrollToPage(page.id);
    },
    [change]
  );

  const handleDeletePage = useCallback(
    (pageId: string) => {
      const pages = docRef.current.pages;
      const index = pages.findIndex((page) => page.id === pageId);
      change(pageId, (d) => removePage(d, pageId), 'edit');
      if (activePageId === pageId) {
        const neighbour = pages[index + 1] ?? pages[index - 1];
        setActivePageId(neighbour?.id ?? null);
      }
    },
    [change, activePageId]
  );

  const handleMovePage = useCallback(
    (pageId: string, offset: number) => change(pageId, (d) => movePage(d, pageId, offset), 'edit'),
    [change]
  );

  const handleSetInsertDefault = useCallback(
    (position: PageInsertPosition) => change(null, (d) => setInsertDefault(d, position), 'setting'),
    [change]
  );

  // --- Tools ---

  const handleToolChange = useCallback(
    (next: NoteTool) => {
      setToolChoice(next);
      if (next === 'keyboard') {
        const target = activePageId ?? docRef.current.pages[0]?.id;
        if (target) {
          // Wait a frame so the text layer accepts touches again before focusing it.
          requestAnimationFrame(() => listRef.current?.focusPageText(target));
        }
      }
    },
    [activePageId]
  );

  const handleColorChange = useCallback(
    (next: string) => {
      setColor(next);
      if (tool !== 'pen') {
        setToolChoice('pen');
      }
    },
    [tool]
  );

  // --- Note actions ---

  const handleBack = useCallback(async () => {
    await flush();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/notes');
    }
  }, [flush]);

  const handleSummarise = useCallback(async () => {
    if (!session || !id || isSummarising) {
      return;
    }
    const text = docPlainText(docRef.current);
    if (text === '') {
      return;
    }
    setIsSummarising(true);
    setNotice(null);
    try {
      const { summary } = await summariseNote(session, {
        title: latest.current.title.trim() || undefined,
        content: text.slice(0, MAX_SUMMARY_INPUT_LENGTH),
      });
      // The summary goes on a new first page, so no page's own text is pushed around.
      insertPage('top', createPage(`Summary\n\n${summary.trim()}`));
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not summarise this note');
    } finally {
      setIsSummarising(false);
    }
  }, [session, id, isSummarising, insertPage]);

  const handleDelete = useCallback(async () => {
    if (!session || !id) {
      return;
    }
    setIsDeleting(true);
    setNotice(null);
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
      setNotice(e instanceof Error ? e.message : 'Could not delete the note');
      setIsDeleting(false);
    }
  }, [session, id, removeFromStore]);

  const showLabel = saveState !== 'idle';
  const canAddPage = doc.pages.length < MAX_PAGES;

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: theme.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <NoteHeader
        title={title}
        onTitleChange={setTitle}
        onTitleBlur={() => title.trim() === '' && setTitle(saved.current.title)}
        saveLabel={showLabel ? SAVE_LABEL[saveState] : ''}
        saveError={saveState === 'error' || saveState === 'tooLarge'}
        loaded={loaded}
        readMode={readMode}
        onToggleReadMode={() => setReadMode((value) => !value)}
        insertDefault={doc.insertDefault}
        canAddPage={canAddPage}
        onAddPage={(position) => insertPage(position)}
        onSetInsertDefault={handleSetInsertDefault}
        onOpenSorter={() => setSorterOpen(true)}
        canSummarise={docPlainText(doc) !== ''}
        isSummarising={isSummarising}
        onSummarise={handleSummarise}
        isDeleting={isDeleting}
        onDelete={handleDelete}
        onBack={handleBack}
      />

      {loadError ? (
        <View style={styles.centered}>
          <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
            {loadError}
          </ThemedText>
        </View>
      ) : !loaded || isDeleting ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.text} />
        </View>
      ) : (
        <View style={[styles.body, isCompactToolbar && styles.bodyCompact]}>
          {!readMode && isCompactToolbar ? (
            <View
              style={{
                paddingLeft: insets.left,
                paddingRight: insets.right,
                backgroundColor: theme.background,
              }}>
              <NoteSideToolbar
                orientation="horizontal"
                tool={tool}
                color={color}
                canUndo={history.past.length > 0}
                canRedo={history.future.length > 0}
                onToolChange={handleToolChange}
                onColorChange={handleColorChange}
                onUndo={undo}
                onRedo={redo}
              />
            </View>
          ) : null}

          <View style={styles.main}>
            {notice ? (
              <Pressable
                accessibilityRole="alert"
                accessibilityHint="Dismisses the message"
                onPress={() => setNotice(null)}
                style={[styles.notice, { backgroundColor: theme.backgroundElement }]}>
                <ThemedText type="small" style={styles.errorText}>
                  {notice}
                </ThemedText>
              </Pressable>
            ) : null}

            <NotePageList
              ref={listRef}
              pages={doc.pages}
              activePageId={activePageId}
              tool={tool}
              color={color}
              readMode={readMode}
              engine={engine}
              canAddPage={canAddPage}
              bottomInset={insets.bottom + (readMode ? 72 : 0)}
              onAddPage={(position) => insertPage(position)}
              onActivePageChange={setActivePageId}
              onTextChange={handleTextChange}
              onStrokeComplete={handleStrokeComplete}
              onErase={handleErase}
            />

            {readMode ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setReadMode(false)}
                style={({ pressed }) => [
                  styles.exitReading,
                  { bottom: insets.bottom + Spacing.four },
                  pressed && styles.pressed,
                ]}>
                <NoteIcon name="pen" size={15} color="#222222" />
                <Text style={styles.exitReadingText}>Return to edit mode</Text>
              </Pressable>
            ) : null}
          </View>

          {!readMode && !isCompactToolbar ? (
            <View
              style={{
                paddingRight: insets.right,
                paddingBottom: insets.bottom,
                backgroundColor: theme.background,
              }}>
              <NoteSideToolbar
                orientation="vertical"
                tool={tool}
                color={color}
                canUndo={history.past.length > 0}
                canRedo={history.future.length > 0}
                onToolChange={handleToolChange}
                onColorChange={handleColorChange}
                onUndo={undo}
                onRedo={redo}
              />
            </View>
          ) : null}
        </View>
      )}

      <PageSorterModal
        visible={sorterOpen}
        pages={doc.pages}
        activePageId={activePageId}
        insertDefault={doc.insertDefault}
        engine={engine}
        canAddPage={canAddPage}
        onClose={() => setSorterOpen(false)}
        onSelect={(pageId) => {
          setSorterOpen(false);
          setActivePageId(pageId);
          listRef.current?.scrollToPage(pageId);
        }}
        onMove={handleMovePage}
        onDelete={handleDeletePage}
        onAddPage={(position) => insertPage(position)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  body: {
    flex: 1,
    flexDirection: 'row',
  },
  bodyCompact: {
    flexDirection: 'column',
  },
  main: {
    flex: 1,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  errorText: {
    color: '#e5484d',
  },
  notice: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  exitReading: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#D5D8DD',
    boxShadow: '0 6px 16px rgba(0, 0, 0, 0.12)',
  },
  exitReadingText: {
    fontSize: 14,
    fontWeight: '500',
    color: '#222222',
  },
  pressed: {
    opacity: 0.7,
  },
});
