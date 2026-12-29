import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ImageActions } from '@/components/notes/image-block';
import { InkSelectionBar } from '@/components/notes/ink-selection-bar';
import { NoteAssetsContext } from '@/components/notes/note-assets-context';
import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { type LinkDialog, LinkSheet } from '@/components/notes/link-sheet';
import type { InsertActions } from '@/components/notes/insert-menu';
import { NoteHeader } from '@/components/notes/note-header';
import { NoteIcon } from '@/components/notes/note-icons';
import { type NotePageListHandle, NotePageList } from '@/components/notes/note-page-list';
import type { StyleState } from '@/components/notes/rich-page-editor';
import type { FormatAction } from '@/components/notes/format-actions';
import type { SketchActions } from '@/components/notes/sketch-block';
import {
  type ConfigurableTool,
  type NoteTool,
  NoteSideToolbar,
} from '@/components/notes/note-side-toolbar';
import { PenSettingsSheet } from '@/components/notes/pen-settings-sheet';
import { PageSorterModal } from '@/components/notes/page-sorter-modal';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { haptic } from '@/lib/haptics';
import { plainTextToMarkdown } from '@/lib/markdown-text';
import { useNoteEngine } from '@/hooks/use-note-engine';
import { usePageFlow } from '@/hooks/use-page-flow';
import { useTheme } from '@/hooks/use-theme';
import { summariseNote, transcribeHandwriting } from '@/lib/ai-api';
import {
  addPage,
  applyBlockInkEdit,
  applyInkEdit,
  deleteImage,
  deleteSketch,
  INK_HEIGHT_STEP,
  insertImage,
  insertSketch,
  setInkHeight,
  CANVAS_FORMAT,
  type CanvasNotePayload,
  createEmptyDoc,
  createPage,
  docPlainText,
  HIGHLIGHTER_COLORS,
  type InkEdit,
  INK_COLORS,
  MAX_PAGES,
  movePage,
  type NotePage,
  type PageInsertPosition,
  parseNoteContent,
  removePage,
  serializeDoc,
  setInsertDefault,
  setPageMarkdown,
} from '@/lib/canvas-note';
import { dropEmptyContinuedPages } from '@/lib/page-flow';
import { strokesToPngDataUrl } from '@/lib/ink-raster';
import { openLink } from '@/lib/open-link';
import { MAX_ASSETS } from '@/lib/note-assets';
import { pickNoteImage } from '@/lib/pick-note-image';
import { straightenStrokes } from '@/lib/ink-shapes';
import {
  getNote,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_SUMMARY_INPUT_LENGTH,
  type NoteInput,
  updateNote,
} from '@/lib/notes-api';
import {
  brushFor,
  type PenSettings,
  rememberedPenSettings,
  rememberPenSettings,
} from '@/lib/pen-settings';
import { shareNote } from '@/lib/share';
import { useNotesStore } from '@/store/notes-store';

const AUTOSAVE_DELAY_MS = 700;
/** Consecutive typing on one page within this window is a single undo step. */
const TEXT_UNDO_WINDOW_MS = 1200;
const MAX_HISTORY = 100;
const COMPACT_TOOLBAR_BREAKPOINT = 768;
/** How long a closing menu Modal needs before the system photo picker can open over it. */
const MODAL_DISMISS_MS = 450;
/** A failed save is tried again this often while the note stays open. */
const SAVE_RETRY_MS = 5000;

type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'tooLarge';

const SAVE_LABEL: Record<SaveState, string> = {
  idle: '',
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Not saved. Retrying…',
  tooLarge: 'Too large to save. Remove some ink or pages',
};

/** A document state to return to, and the page the change touched (to bring it into view). */
type HistoryEntry = { doc: CanvasNotePayload; pageId: string | null };
type History = { past: HistoryEntry[]; future: HistoryEntry[] };
/** `flow` is text moving to the next page: part of the typing that caused it when undone. */
type ChangeKind = 'text' | 'edit' | 'flow' | 'setting';
/** A lasso selection: strokes of a page's own ink, or (with `inkId`) of one of its sketch blocks. */
type Selection = { pageId: string; inkId?: string; ids: ReadonlySet<string> };

export default function NoteScreen() {
  const { id, isNew } = useLocalSearchParams<{ id: string; isNew?: string }>();
  const isNewNote = isNew === '1';
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const theme = useTheme();
  const isCompactToolbar = windowWidth > 0 && windowWidth < COMPACT_TOOLBAR_BREAKPOINT;
  const { session, userId } = useSession();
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
  const [penSettings, setPenSettingsState] = useState<PenSettings>(rememberedPenSettings);
  const [settingsTool, setSettingsTool] = useState<ConfigurableTool | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  /** The sketch block open for drawing, if any. */
  const [editingInk, setEditingInk] = useState<{ pageId: string; inkId: string } | null>(null);
  const [isConverting, setIsConverting] = useState(false);
  const noteKey = `${id ?? ''}:${isNewNote ? '1' : '0'}`;
  const [readModeState, setReadModeState] = useState<{ key: string; value: boolean }>({
    key: noteKey,
    value: !isNewNote,
  });
  const readMode = readModeState.key === noteKey ? readModeState.value : !isNewNote;
  const setReadMode = useCallback(
    (next: boolean | ((current: boolean) => boolean)) => {
      setReadModeState((prev) => {
        const current = prev.key === noteKey ? prev.value : !isNewNote;
        const value = typeof next === 'function' ? next(current) : next;
        return { key: noteKey, value };
      });
    },
    [noteKey, isNewNote]
  );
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
      setPenSettingsState((current) => {
        const index = INK_COLORS.findIndex((ink) => ink.value === current.pen.color);
        const next = { ...current, pen: { ...current.pen, color: INK_COLORS[(index + 1) % INK_COLORS.length].value } };
        rememberPenSettings(next);
        return next;
      }),
  });
  const tool: NoteTool =
    toolChoice ?? (engine === 'spen' && spen.insertionState === 'detached' ? 'pen' : 'keyboard');
  const isHighlighter = tool === 'highlighter';
  const brush = useMemo(() => brushFor(penSettings, isHighlighter), [penSettings, isHighlighter]);
  const eraser = useMemo(
    () => ({ mode: penSettings.eraser.mode, size: penSettings.eraser.size }),
    [penSettings.eraser.mode, penSettings.eraser.size]
  );
  const color = isHighlighter ? penSettings.highlighter.color : penSettings.pen.color;
  const swatches = isHighlighter ? HIGHLIGHTER_COLORS.slice(0, 3) : INK_COLORS;

  const setPenSettings = useCallback((next: PenSettings) => {
    rememberPenSettings(next);
    setPenSettingsState(next);
  }, []);

  /** The lasso selection, minus strokes that are gone (erased, undone); `null` when empty. */
  const activeSelection = useMemo<Selection | null>(() => {
    if (!selection || tool !== 'lasso') {
      return null;
    }
    const page = doc.pages.find((p) => p.id === selection.pageId);
    const strokes = selection.inkId ? doc.inks[selection.inkId]?.strokes : page?.strokes;
    const ids = new Set(strokes?.filter((stroke) => selection.ids.has(stroke.id)).map((stroke) => stroke.id));
    return ids.size > 0 ? { pageId: selection.pageId, inkId: selection.inkId, ids } : null;
  }, [selection, tool, doc]);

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

  // A save that failed (offline, server hiccup) is retried on its own, so the note, and the photos
  // it points at, reach the server as soon as the connection is back, without another edit.
  useEffect(() => {
    if (saveState !== 'error') {
      return;
    }
    const timer = setTimeout(() => void flush(), SAVE_RETRY_MS);
    return () => clearTimeout(timer);
  }, [saveState, flush]);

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
      if (kind !== 'setting' && kind !== 'flow' && !folds) {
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

  const {
    onOverflow,
    onEdited,
    onBackspaceAtStart,
    release: releaseFlow,
    fitAll,
  } = usePageFlow({ doc, docRef, listRef, change, onCaretPage: setActivePageId });

  const restore = useCallback((entry: HistoryEntry) => {
    lastTextEdit.current = null;
    releaseFlow();
    docRef.current = entry.doc;
    setDoc(entry.doc);
    if (entry.pageId && entry.doc.pages.some((page) => page.id === entry.pageId)) {
      setActivePageId(entry.pageId);
      listRef.current?.scrollToPage(entry.pageId);
    }
  }, [releaseFlow]);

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

  const handleMarkdownChange = useCallback(
    (pageId: string, markdown: string) => {
      change(pageId, (d) => setPageMarkdown(d, pageId, markdown), 'text');
      onEdited(pageId);
    },
    [change, onEdited]
  );

  /** Formatting at the caret of the page being typed on; drives the format bar's highlights. */
  const [formatState, setFormatState] = useState<{ pageId: string; state: StyleState } | null>(null);
  const handleFormatState = useCallback(
    (pageId: string, state: StyleState) => setFormatState({ pageId, state }),
    []
  );
  /** Formatting at the caret of the page being typed on (lights the toolbar's format buttons). */
  const activeFormatState = formatState?.pageId === activePageId ? formatState.state : null;
  const [linkDialog, setLinkDialog] = useState<(LinkDialog & { pageId: string }) | null>(null);
  const handleFormat = useCallback(
    (action: FormatAction) => {
      const target = activePageId ?? docRef.current.pages[0]?.id;
      if (!target) {
        return;
      }
      if (action === 'link') {
        // Link card: the selected text is read now, before the card takes the focus.
        const link = activeFormatState?.link;
        const selected = listRef.current?.getEditor(target)?.selection();
        setLinkDialog({
          pageId: target,
          mode: link?.isActive ? 'edit' : 'create',
          hasSelection: selected?.hasSelection ?? false,
          selectedText: selected?.text ?? '',
          url: link?.isActive ? link.destination : '',
        });
        return;
      }
      listRef.current?.formatPage(target, action);
    },
    [activePageId, activeFormatState]
  );

  /** Runs a link action on the page's editor once the card has finished closing. */
  const withLinkEditor = useCallback(
    async (
      dialog: LinkDialog & { pageId: string },
      run: (editor: NonNullable<ReturnType<NonNullable<typeof listRef.current>['getEditor']>>) => Promise<void>
    ) => {
      setLinkDialog(null);
      if (Platform.OS !== 'web') {
        await new Promise((resolve) => setTimeout(resolve, MODAL_DISMISS_MS));
      }
      const editor = listRef.current?.getEditor(dialog.pageId);
      if (editor) {
        await run(editor);
      }
    },
    []
  );

  const handleInkEdit = useCallback(
    (pageId: string, edit: InkEdit) => {
      change(pageId, (d) => applyInkEdit(d, pageId, edit), 'edit');
      if (edit.markdown !== undefined) {
        onEdited(pageId);
      }
    },
    [change, onEdited]
  );

  const handleSelect = useCallback((pageId: string, ids: ReadonlySet<string> | null) => {
    setSelection(ids && ids.size > 0 ? { pageId, ids } : null);
  }, []);

  // --- Sketch blocks ---

  const handleBlockEdit = useCallback(
    (inkId: string, edit: InkEdit) => {
      const page = docRef.current.pages.find((p) => p.markdown.includes(inkId));
      change(page?.id ?? null, (d) => applyBlockInkEdit(d, inkId, edit), 'edit');
    },
    [change]
  );

  /** One stroke edit on whatever the selection is in: a page's own ink or a sketch block. */
  const editSelected = useCallback(
    (target: { pageId: string; inkId?: string }, edit: InkEdit) =>
      target.inkId ? handleBlockEdit(target.inkId, edit) : handleInkEdit(target.pageId, edit),
    [handleBlockEdit, handleInkEdit]
  );

  // A sketch that is gone (undone, deleted) or hidden by reading mode is not open.
  const editingInkId =
    editingInk && !readMode && doc.inks[editingInk.inkId] ? editingInk.inkId : null;

  const sketchActions = useMemo<SketchActions>(
    () => ({
      editingInkId,
      selection: selection?.inkId && tool === 'lasso' ? { inkId: selection.inkId, ids: selection.ids } : null,
      onEdit: (pageId, inkId) => {
        setEditingInk({ pageId, inkId });
        setActivePageId(pageId);
        setSelection(null);
        // Tapping a sketch with the keyboard tool opens it with the pen.
        setToolChoice((current) => (current === null || current === 'keyboard' ? 'pen' : current));
      },
      onDone: () => {
        setEditingInk(null);
        setSelection(null);
      },
      onInkEdit: handleBlockEdit,
      onSelect: (pageId, inkId, ids) =>
        setSelection(ids && ids.size > 0 ? { pageId, inkId, ids } : null),
      onGrow: (inkId) => {
        const block = docRef.current.inks[inkId];
        const page = docRef.current.pages.find((p) => p.markdown.includes(inkId));
        if (block) {
          change(page?.id ?? null, (d) => setInkHeight(d, inkId, block.height + INK_HEIGHT_STEP), 'edit');
        }
      },
      onDelete: (pageId, inkId) => {
        change(pageId, (d) => deleteSketch(d, pageId, inkId), 'edit');
        setEditingInk(null);
        setSelection(null);
      },
    }),
    [editingInkId, selection, tool, handleBlockEdit, change]
  );

  // --- Photos ---

  const imageActions = useMemo<ImageActions>(
    () => ({
      onDelete: (pageId, assetId) => change(pageId, (d) => deleteImage(d, pageId, assetId), 'edit'),
    }),
    [change]
  );
  const assetsContext = useMemo(() => ({ noteId: id }), [id]);
  const [addingImage, setAddingImage] = useState(false);

  /**
   * Insert > Photo: pick, shrink, store on the device and queue the upload (all inside
   * `pickNoteImage`), then add the block after the text being typed in. The photo is already
   * safe on the device when the block appears, whatever happens to the note or the connection.
   */
  const handleInsertImage = useCallback(async () => {
    const pageId = activePageId ?? docRef.current.pages[0]?.id;
    if (!pageId || !userId || addingImage) {
      return;
    }
    if (Object.keys(docRef.current.assets).length >= MAX_ASSETS) {
      setNotice(`A note can hold at most ${MAX_ASSETS} photos`);
      return;
    }
    const textIndex = listRef.current?.focusedTextIndex(pageId) ?? 0;
    setAddingImage(true);
    try {
      // The Insert menu is a Modal that is still closing: iOS refuses to present the photo
      // picker over it (the call just never returns), so wait for the dismissal to finish.
      if (Platform.OS !== 'web') {
        await new Promise((resolve) => setTimeout(resolve, MODAL_DISMISS_MS));
      }
      const picked = await pickNoteImage(id, userId);
      if (picked.status === 'failed') {
        setNotice(picked.message);
        return;
      }
      if (picked.status !== 'picked') {
        return;
      }
      // The note may have changed while the picker was open: insert into the latest document.
      if (!insertImage(docRef.current, pageId, textIndex, picked.asset)) {
        setNotice('This page cannot hold another photo');
        return;
      }
      change(pageId, (d) => insertImage(d, pageId, textIndex, picked.asset) ?? d, 'edit');
      onEdited(pageId);
      haptic('success');
      setActivePageId(pageId);
    } finally {
      setAddingImage(false);
    }
  }, [activePageId, userId, addingImage, id, change, onEdited]);

  /** Insert > Sketch: a new block after the text being typed in, open for drawing. */
  const handleInsertSketch = useCallback(() => {
    const pageId = activePageId ?? docRef.current.pages[0]?.id;
    if (!pageId) {
      return;
    }
    const textIndex = listRef.current?.focusedTextIndex(pageId) ?? 0;
    const inserted = insertSketch(docRef.current, pageId, textIndex);
    if (!inserted) {
      setNotice('This page cannot hold another sketch');
      return;
    }
    change(pageId, () => inserted.doc, 'edit');
    setActivePageId(pageId);
    setSelection(null);
    setEditingInk({ pageId, inkId: inserted.inkId });
    setToolChoice((current) => (current === null || current === 'keyboard' ? 'pen' : current));
  }, [activePageId, change]);



  // --- Lasso selection actions ---

  const selectedStrokes = useCallback(() => {
    if (!activeSelection) {
      return null;
    }
    const page = docRef.current.pages.find((p) => p.id === activeSelection.pageId);
    const source = activeSelection.inkId ? docRef.current.inks[activeSelection.inkId]?.strokes : page?.strokes;
    return page && source
      ? {
          page,
          inkId: activeSelection.inkId,
          strokes: source.filter((stroke) => activeSelection.ids.has(stroke.id)),
        }
      : null;
  }, [activeSelection]);

  const handleDeleteSelection = useCallback(() => {
    if (activeSelection) {
      editSelected(activeSelection, { remove: activeSelection.ids });
      setSelection(null);
    }
  }, [activeSelection, editSelected]);

  const handleRecolorSelection = useCallback(
    (next: string) => {
      const picked = selectedStrokes();
      if (picked) {
        editSelected(
          { pageId: picked.page.id, inkId: picked.inkId },
          {
            replace: new Map(
              picked.strokes
                .filter((stroke) => stroke.tool !== 'highlighter')
                .map((stroke) => [stroke.id, { ...stroke, color: next }])
            ),
          }
        );
      }
    },
    [selectedStrokes, editSelected]
  );

  const handleStraightenSelection = useCallback(() => {
    const picked = selectedStrokes();
    if (!picked) {
      return;
    }
    const replace = straightenStrokes(picked.strokes);
    if (replace.size === 0) {
      setNotice('This writing is already level');
      return;
    }
    editSelected({ pageId: picked.page.id, inkId: picked.inkId }, { replace });
  }, [selectedStrokes, editSelected]);

  /**
   * Handwriting to text: the selected strokes are rendered to a black-and-white PNG and read by
   * a vision model on the server. The text is added to the page's typed text and the handwriting
   * is removed, in one undo step.
   */
  const handleConvertSelection = useCallback(async () => {
    const picked = selectedStrokes();
    if (!session || !picked || isConverting) {
      return;
    }
    const image = strokesToPngDataUrl(picked.strokes);
    if (!image) {
      return;
    }
    setIsConverting(true);
    setNotice(null);
    try {
      const { text } = await transcribeHandwriting(session, image);
      const typed = text.trim();
      if (typed === '') {
        setNotice('No writing found in the selection');
        return;
      }
      const page = docRef.current.pages.find((p) => p.id === picked.page.id);
      if (!page) {
        return;
      }
      haptic('success');
      const separator = page.markdown === '' || page.markdown.endsWith('\n') ? '' : '\n\n';
      const remove = new Set(picked.strokes.map((stroke) => stroke.id));
      const markdown = `${page.markdown}${separator}${plainTextToMarkdown(typed)}`;
      if (picked.inkId) {
        // The writing leaves the sketch and its text goes at the end of the page, in one step.
        const inkId = picked.inkId;
        change(
          page.id,
          (d) => applyInkEdit(applyBlockInkEdit(d, inkId, { remove }), page.id, { markdown }),
          'edit'
        );
        onEdited(page.id);
      } else {
        handleInkEdit(page.id, { remove, markdown });
      }
      setSelection(null);
    } catch (e) {
      haptic('error');
      setNotice(e instanceof Error ? e.message : 'Could not read the handwriting');
    } finally {
      setIsConverting(false);
    }
  }, [session, selectedStrokes, isConverting, handleInkEdit, change, onEdited]);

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
      if (next !== 'lasso') {
        setSelection(null);
      }
      if (next === 'keyboard') {
        setEditingInk(null);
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
      if (tool === 'highlighter') {
        setPenSettings({ ...penSettings, highlighter: { ...penSettings.highlighter, color: next } });
        return;
      }
      setPenSettings({ ...penSettings, pen: { ...penSettings.pen, color: next } });
      if (tool !== 'pen') {
        handleToolChange('pen');
      }
    },
    [tool, penSettings, setPenSettings, handleToolChange]
  );

  // --- Note actions ---

  const handleBack = useCallback(async () => {
    // Enter on a page's last line starts a new page; do not keep it if nothing was typed there.
    change(null, dropEmptyContinuedPages, 'setting');
    await flush();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/notes');
    }
  }, [change, flush]);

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
      haptic('success');
      const page = createPage(`# Summary\n\n${summary.trim()}`);
      insertPage('top', page);
      onEdited(page.id);
    } catch (e) {
      haptic('error');
      setNotice(e instanceof Error ? e.message : 'Could not summarise this note');
    } finally {
      setIsSummarising(false);
    }
  }, [session, id, isSummarising, insertPage, onEdited]);

  const handleShare = useCallback(async () => {
    try {
      await shareNote(latest.current.title, docPlainText(docRef.current));
    } catch (e) {
      haptic('error');
      setNotice(e instanceof Error ? e.message : 'Could not share this note');
    }
  }, []);

  const handleDelete = useCallback(async () => {
    if (!session || !id) {
      return;
    }
    setIsDeleting(true);
    setNotice(null);
    try {
      loadedRef.current = false; // nothing left to autosave
      await removeFromStore(session, id);
      haptic('success');
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/notes');
      }
    } catch (e) {
      loadedRef.current = true;
      haptic('error');
      setNotice(e instanceof Error ? e.message : 'Could not delete the note');
      setIsDeleting(false);
    }
  }, [session, id, removeFromStore]);

  const showLabel = saveState !== 'idle';
  const canAddPage = doc.pages.length < MAX_PAGES;
  const insertActions: InsertActions = {
    insertDefault: doc.insertDefault,
    canAddPage,
    onAddPage: (position) => insertPage(position),
    onInsertSketch: handleInsertSketch,
    onInsertImage: () => void handleInsertImage(),
    onSetInsertDefault: handleSetInsertDefault,
  };

  return (
    <KeyboardAvoider style={[styles.screen, { backgroundColor: theme.background }]}>
      {/*
        From iOS 26 a swipe anywhere on the screen goes back, which would steal horizontal pen
        and finger strokes. While a drawing tool is in hand only the edge swipe goes back.
      */}
      <Stack.Screen options={{ fullScreenGestureEnabled: readMode || tool === 'keyboard' }} />
      <NoteHeader
        title={title}
        onTitleChange={setTitle}
        onTitleBlur={() => title.trim() === '' && setTitle(saved.current.title)}
        saveLabel={showLabel ? SAVE_LABEL[saveState] : ''}
        saveError={saveState === 'error' || saveState === 'tooLarge'}
        loaded={loaded}
        readMode={readMode}
        onToggleReadMode={() => {
          setEditingInk(null);
          change(null, dropEmptyContinuedPages, 'setting');
          setReadMode((value) => !value);
        }}
        onOpenSorter={() => setSorterOpen(true)}
        canSummarise={docPlainText(doc) !== ''}
        isSummarising={isSummarising}
        onSummarise={handleSummarise}
        canShare={docPlainText(doc) !== ''}
        onShare={() => void handleShare()}
        onFitPages={() => {
          setReadMode(false);
          fitAll();
        }}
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
                swatches={swatches}
                canUndo={history.past.length > 0}
                canRedo={history.future.length > 0}
                formatState={activeFormatState}
                onFormat={handleFormat}
                onToolChange={handleToolChange}
                onColorChange={handleColorChange}
                onOpenSettings={setSettingsTool}
                onUndo={undo}
                onRedo={redo}
                insert={insertActions}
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

            <NoteAssetsContext.Provider value={assetsContext}>
              <NotePageList
                ref={listRef}
                pages={doc.pages}
                inks={doc.inks}
                sketch={sketchActions}
                assets={doc.assets}
                image={imageActions}
                activePageId={activePageId}
                tool={tool}
                brush={brush}
                eraser={eraser}
                autoShape={penSettings.autoShape}
                selection={activeSelection}
                readMode={readMode}
                engine={engine}
                canAddPage={canAddPage}
                bottomInset={insets.bottom + (readMode ? 72 : 0)}
                onAddPage={(position) => insertPage(position)}
                onActivePageChange={setActivePageId}
                onMarkdownChange={handleMarkdownChange}
                onFormatState={handleFormatState}
                onOverflow={onOverflow}
                onBackspaceAtStart={onBackspaceAtStart}
                onInkEdit={handleInkEdit}
                onSelect={handleSelect}
              />
            </NoteAssetsContext.Provider>

            {activeSelection && !readMode ? (
              <InkSelectionBar
                count={activeSelection.ids.size}
                bottom={insets.bottom + Spacing.three}
                converting={isConverting}
                onConvertToText={handleConvertSelection}
                onStraighten={handleStraightenSelection}
                onRecolor={handleRecolorSelection}
                onDelete={handleDeleteSelection}
                onDone={() => setSelection(null)}
              />
            ) : null}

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
                <Text style={styles.exitReadingText}>Edit mode</Text>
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
                swatches={swatches}
                canUndo={history.past.length > 0}
                canRedo={history.future.length > 0}
                formatState={activeFormatState}
                onFormat={handleFormat}
                onToolChange={handleToolChange}
                onColorChange={handleColorChange}
                onOpenSettings={setSettingsTool}
                onUndo={undo}
                onRedo={redo}
                insert={insertActions}
              />
            </View>
          ) : null}
        </View>
      )}

      <PenSettingsSheet
        tool={settingsTool}
        settings={penSettings}
        onChange={setPenSettings}
        onClose={() => setSettingsTool(null)}
      />

      {linkDialog ? (
        <LinkSheet
          dialog={linkDialog}
          onClose={() => setLinkDialog(null)}
          onOpen={(url) => {
            openLink(url);
          }}
          onRemove={() => void withLinkEditor(linkDialog, (editor) => editor.unlink(linkDialog.url))}
          onSave={(text, url) =>
            void withLinkEditor(linkDialog, (editor) =>
              linkDialog.mode === 'edit'
                ? editor.editLink(linkDialog.url, url)
                : editor.applyLink({
                    text: linkDialog.hasSelection ? linkDialog.selectedText || text : text,
                    url,
                    wrapSelection: linkDialog.hasSelection,
                  })
            )
          }
        />
      ) : null}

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
    </KeyboardAvoider>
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
