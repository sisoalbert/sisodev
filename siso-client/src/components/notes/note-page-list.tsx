import { type ComponentRef, type Ref, useCallback, useImperativeHandle, useRef, useState } from 'react';
import {
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { NoteIcon } from '@/components/notes/note-icons';
import type { Brush, EraserSettings, PanScrollPhase } from '@/components/note-sketch-pad.types';
import { NotePageCard } from '@/components/notes/note-page-card';
import type { PageEditorHandle } from '@/components/notes/page-body';
import type { StyleState } from '@/components/notes/rich-page-editor';
import type { ImageActions } from '@/components/notes/image-block';
import type { SketchActions } from '@/components/notes/sketch-block';
import type { FormatAction } from '@/components/notes/format-actions';
import type { NoteTool } from '@/components/notes/note-side-toolbar';
import { Pressable } from '@/components/pressable';
import { Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import type { NoteEngine } from '@/hooks/use-note-engine';
import type { InkBlock, InkEdit, NotePage, PageInsertPosition } from '@/lib/canvas-note';
import type { AssetRef } from '@/lib/note-assets';
import type { CaretTarget } from '@/lib/page-flow';

export const WORKSPACE_LIGHT = '#E6E7E9';
export const WORKSPACE_DARK = '#1C1D20';
const MAX_PAGE_WIDTH = 760;
const PAGE_GAP = 20;
/** Pages this far from the active one (each way) draw ink with a Skia canvas. */
const SKIA_PAGE_WINDOW = 2;

export type NotePageListHandle = {
  /** Scrolls a page into view, now or as soon as it has been laid out. */
  scrollToPage: (pageId: string) => void;
  focusPageText: (pageId: string) => void;
  /** Puts the caret in a page's text and brings that page into view if it is not. */
  focusTextAt: (caret: CaretTarget) => void;
  /** Applies a formatting button to the page's selection. */
  formatPage: (pageId: string, action: FormatAction) => void;
  /** A page's editor handle (text selection and link actions), if it is mounted. */
  getEditor: (pageId: string) => PageEditorHandle | undefined;
  /** Which text segment of the page was typed in last (0-based), for inserting a sketch there. */
  focusedTextIndex: (pageId: string) => number;
};

type Props = {
  ref?: Ref<NotePageListHandle>;
  pages: NotePage[];
  inks: Record<string, InkBlock>;
  sketch: SketchActions;
  assets: Record<string, AssetRef>;
  image: ImageActions;
  activePageId: string | null;
  tool: NoteTool;
  brush: Brush;
  eraser: EraserSettings;
  autoShape: boolean;
  /** The lasso selection: its page and stroke ids. */
  selection: { pageId: string; inkId?: string; ids: ReadonlySet<string> } | null;
  readMode: boolean;
  engine: NoteEngine;
  canAddPage: boolean;
  bottomInset: number;
  onAddPage: (position: PageInsertPosition) => void;
  onActivePageChange: (pageId: string) => void;
  onMarkdownChange: (pageId: string, markdown: string) => void;
  /** The formatting at the caret of a page's editor, for the format bar. */
  onFormatState: (pageId: string, state: StyleState) => void;
  /** See `NotePageCard`. */
  onOverflow: (pageId: string, units: number) => void;
  onBackspaceAtStart: (pageId: string) => boolean;
  onInkEdit: (pageId: string, edit: InkEdit) => void;
  onSelect: (pageId: string, ids: ReadonlySet<string> | null) => void;
};

/**
 * The scrolling grey workspace: "Add paper on top", every page stacked vertically, then
 * "Add paper at bottom". Tracks which page is in the middle of the viewport as the active page.
 */
export function NotePageList({
  ref,
  pages,
  inks,
  sketch,
  assets,
  image,
  activePageId,
  tool,
  brush,
  eraser,
  autoShape,
  selection,
  readMode,
  engine,
  canAddPage,
  bottomInset,
  onAddPage,
  onActivePageChange,
  onMarkdownChange,
  onFormatState,
  onOverflow,
  onBackspaceAtStart,
  onInkEdit,
  onSelect,
}: Props) {
  const scheme = useColorScheme();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const layouts = useRef(new Map<string, { y: number; height: number }>());
  const editors = useRef(new Map<string, PageEditorHandle>());
  const pendingScroll = useRef<string | null>(null);
  const pendingReveal = useRef<CaretTarget | null>(null);
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  const scrollY = useRef(0);
  const panStart = useRef({ offset: 0, pageY: 0 });
  const [viewportWidth, setViewportWidth] = useState(0);

  /**
   * While a drawing tool is in hand on a touch screen, a finger on a page draws, so the list
   * does not scroll by itself (iOS and Android would otherwise take vertical strokes as a
   * scroll). Two fingers on a page, or one finger on the grey margins, scroll it instead.
   * The S Pen surface keeps native scrolling: only the pen draws there.
   */
  const drawing = !readMode && tool !== 'keyboard' && engine === 'touch';

  /** Scrolls by a drag: `start` remembers the offset, `move` follows the total distance. */
  const panScroll = useCallback((phase: PanScrollPhase, dy: number) => {
    if (phase === 'start') {
      panStart.current.offset = scrollY.current;
    } else if (phase === 'move') {
      const max = Math.max(0, contentHeight.current - viewportHeight.current);
      const y = Math.min(max, Math.max(0, panStart.current.offset - dy));
      scrollRef.current?.scrollTo({ y, animated: false });
    }
  }, []);

  const marginGrant = (event: GestureResponderEvent) => {
    panStart.current.pageY = event.nativeEvent.pageY;
    panScroll('start', 0);
  };
  const marginMove = (event: GestureResponderEvent) =>
    panScroll('move', event.nativeEvent.pageY - panStart.current.pageY);

  const gutter = viewportWidth < 600 ? Spacing.three : Spacing.five;
  const pageWidth = Math.max(0, Math.min(MAX_PAGE_WIDTH, viewportWidth - gutter * 2));

  const registerEditor = useCallback((pageId: string, editor: PageEditorHandle | null) => {
    if (editor) {
      editors.current.set(pageId, editor);
    } else {
      editors.current.delete(pageId);
    }
  }, []);

  const scrollTo = (pageId: string) => {
    const layout = layouts.current.get(pageId);
    if (!layout) {
      pendingScroll.current = pageId;
      return;
    }
    pendingScroll.current = null;
    const centered = layout.y - Math.max(0, (viewportHeight.current - layout.height) / 2);
    scrollRef.current?.scrollTo({ y: Math.max(0, centered), animated: true });
  };

  /** Scrolls just enough to see the edge of the page the caret went to (its top, or its bottom). */
  const reveal = (caret: CaretTarget) => {
    const layout = layouts.current.get(caret.pageId);
    if (!layout) {
      pendingReveal.current = caret;
      return;
    }
    pendingReveal.current = null;
    const view = viewportHeight.current;
    // Text arrives at the top of the next page, or goes back to the bottom of the previous one.
    const forward = layout.y + layout.height / 2 > scrollY.current + view / 2;
    const edge = forward ? layout.y : layout.y + layout.height;
    const visible = forward
      ? edge > scrollY.current && edge < scrollY.current + view * 0.6
      : edge > scrollY.current + view * 0.3 && edge < scrollY.current + view;
    if (!visible) {
      scrollRef.current?.scrollTo({ y: Math.max(0, edge - view * (forward ? 0.35 : 0.6)), animated: true });
    }
  };

  useImperativeHandle(ref, () => ({
    focusTextAt: (caret) => {
      editors.current.get(caret.pageId)?.focusTextAt(caret.textIndex, caret.offset);
      reveal(caret);
    },
    scrollToPage: scrollTo,
    focusPageText: (pageId) => editors.current.get(pageId)?.focus(),
    focusedTextIndex: (pageId) => editors.current.get(pageId)?.focusedTextIndex() ?? 0,
    getEditor: (pageId) => editors.current.get(pageId),
    formatPage: (pageId, action) => {
      const editor = editors.current.get(pageId);
      if (!editor) {
        return;
      }
      switch (action) {
        case 'h1':
          return editor.toggleHeading(1);
        case 'h2':
          return editor.toggleHeading(2);
        case 'bold':
          return editor.toggleBold();
        case 'italic':
          return editor.toggleItalic();
        case 'underline':
          return editor.toggleUnderline();
        case 'strikethrough':
          return editor.toggleStrikethrough();
        case 'bullets':
          return editor.toggleUnorderedList();
        case 'numbers':
          return editor.toggleOrderedList();
        case 'link':
          return; // opens the link card (note screen), which then calls the editor's link actions
      }
    },
  }));

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollY.current = event.nativeEvent.contentOffset.y;
    const center = event.nativeEvent.contentOffset.y + viewportHeight.current / 2;
    let closest: string | null = null;
    let best = Infinity;
    for (const page of pages) {
      const layout = layouts.current.get(page.id);
      if (!layout) {
        continue;
      }
      const distance = Math.abs(layout.y + layout.height / 2 - center);
      if (distance < best) {
        best = distance;
        closest = page.id;
      }
    }
    if (closest && closest !== activePageId) {
      onActivePageChange(closest);
    }
  };

  const activeIndex = pages.findIndex((page) => page.id === activePageId);
  const workspace = scheme === 'dark' ? WORKSPACE_DARK : WORKSPACE_LIGHT;

  const addPill = (position: PageInsertPosition) =>
    readMode ? null : (
      <Pressable
        accessibilityRole="button"
        disabled={!canAddPage}
        onPress={() => onAddPage(position)}
        style={({ pressed }) => [styles.pill, (pressed || !canAddPage) && styles.pressed]}>
        <NoteIcon name="plus" size={13} color="#4B5058" />
        <Text style={styles.pillText}>
          {position === 'top' ? 'Add paper on top' : 'Add paper at bottom'}
        </Text>
      </Pressable>
    );

  return (
    <ScrollView
      ref={scrollRef}
      style={[styles.workspace, { backgroundColor: workspace }]}
      keyboardShouldPersistTaps="handled"
      scrollEnabled={!drawing}
      scrollEventThrottle={16}
      onScroll={handleScroll}
      onContentSizeChange={(_, height) => {
        contentHeight.current = height;
      }}
      onLayout={(event) => {
        viewportHeight.current = event.nativeEvent.layout.height;
        setViewportWidth(event.nativeEvent.layout.width);
      }}
      contentContainerStyle={styles.contentContainer}>
      {pageWidth > 0 ? (
        // Touches that no page or button takes (the grey margins) scroll the list while drawing.
        <View
          style={[styles.content, { paddingBottom: Spacing.five + bottomInset }]}
          onStartShouldSetResponder={() => drawing}
          onMoveShouldSetResponder={() => drawing}
          onResponderTerminationRequest={() => false}
          onResponderGrant={marginGrant}
          onResponderMove={marginMove}>
          {addPill('top')}
          {pages.map((page, index) => (
            <NotePageCard
              key={page.id}
              page={page}
              index={index}
              total={pages.length}
              width={pageWidth}
              tool={tool}
              brush={brush}
              eraser={eraser}
              autoShape={autoShape}
              selection={selection?.pageId === page.id && !selection.inkId ? selection.ids : null}
              inks={inks}
              sketch={sketch}
              assets={assets}
              image={image}
              readMode={readMode}
              engine={engine}
              active={page.id === activePageId}
              skia={Math.abs(index - Math.max(0, activeIndex)) <= SKIA_PAGE_WINDOW}
              onEditorReady={registerEditor}
              onFormatState={onFormatState}
              onMarkdownChange={onMarkdownChange}
              onOverflow={onOverflow}
              onBackspaceAtStart={onBackspaceAtStart}
              onInkEdit={onInkEdit}
              onSelect={onSelect}
              onPanScroll={drawing ? panScroll : undefined}
              onActivate={onActivePageChange}
              onLayout={(pageId, event) => {
                const { y, height } = event.nativeEvent.layout;
                layouts.current.set(pageId, { y, height });
                if (pendingScroll.current === pageId) {
                  scrollTo(pageId);
                }
                if (pendingReveal.current?.pageId === pageId) {
                  reveal(pendingReveal.current);
                }
              }}
            />
          ))}
          {addPill('bottom')}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  workspace: {
    flex: 1,
  },
  contentContainer: {
    flexGrow: 1,
  },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    paddingTop: Spacing.four,
    gap: PAGE_GAP,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#D5D8DD',
  },
  pillText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#4B5058',
  },
  pressed: {
    opacity: 0.55,
  },
});
