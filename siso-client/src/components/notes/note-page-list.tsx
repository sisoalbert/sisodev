import { type ComponentRef, type Ref, useImperativeHandle, useRef, useState } from 'react';
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
} from 'react-native';

import { NoteIcon } from '@/components/notes/note-icons';
import { NotePageCard } from '@/components/notes/note-page-card';
import type { NoteTool } from '@/components/notes/note-side-toolbar';
import { Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import type { NoteEngine } from '@/hooks/use-note-engine';
import type { NotePage, PageInsertPosition, Stroke } from '@/lib/canvas-note';

export const WORKSPACE_LIGHT = '#E6E7E9';
export const WORKSPACE_DARK = '#1C1D20';
const MAX_PAGE_WIDTH = 760;
const PAGE_GAP = 20;

export type NotePageListHandle = {
  /** Scrolls a page into view, now or as soon as it has been laid out. */
  scrollToPage: (pageId: string) => void;
  focusPageText: (pageId: string) => void;
};

type Props = {
  ref?: Ref<NotePageListHandle>;
  pages: NotePage[];
  activePageId: string | null;
  tool: NoteTool;
  color: string;
  readMode: boolean;
  engine: NoteEngine;
  canAddPage: boolean;
  bottomInset: number;
  onAddPage: (position: PageInsertPosition) => void;
  onActivePageChange: (pageId: string) => void;
  onTextChange: (pageId: string, text: string) => void;
  onStrokeComplete: (pageId: string, stroke: Stroke) => void;
  onErase: (pageId: string, strokeIds: ReadonlySet<string>) => void;
};

/**
 * The scrolling grey workspace: "Add paper on top", every page stacked vertically, then
 * "Add paper at bottom". Tracks which page is in the middle of the viewport as the active page.
 */
export function NotePageList({
  ref,
  pages,
  activePageId,
  tool,
  color,
  readMode,
  engine,
  canAddPage,
  bottomInset,
  onAddPage,
  onActivePageChange,
  onTextChange,
  onStrokeComplete,
  onErase,
}: Props) {
  const scheme = useColorScheme();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const layouts = useRef(new Map<string, { y: number; height: number }>());
  const inputs = useRef(new Map<string, ComponentRef<typeof TextInput>>());
  const pendingScroll = useRef<string | null>(null);
  const viewportHeight = useRef(0);
  const [viewportWidth, setViewportWidth] = useState(0);

  const gutter = viewportWidth < 600 ? Spacing.three : Spacing.five;
  const pageWidth = Math.max(0, Math.min(MAX_PAGE_WIDTH, viewportWidth - gutter * 2));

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

  useImperativeHandle(ref, () => ({
    scrollToPage: scrollTo,
    focusPageText: (pageId) => inputs.current.get(pageId)?.focus(),
  }));

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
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
      scrollEventThrottle={64}
      onScroll={handleScroll}
      onLayout={(event) => {
        viewportHeight.current = event.nativeEvent.layout.height;
        setViewportWidth(event.nativeEvent.layout.width);
      }}
      contentContainerStyle={[styles.content, { paddingBottom: Spacing.five + bottomInset }]}>
      {pageWidth > 0 ? (
        <>
          {addPill('top')}
          {pages.map((page, index) => (
            <NotePageCard
              key={page.id}
              page={page}
              index={index}
              total={pages.length}
              width={pageWidth}
              tool={tool}
              color={color}
              readMode={readMode}
              engine={engine}
              active={page.id === activePageId}
              inputRef={(input) => {
                if (input) {
                  inputs.current.set(page.id, input);
                } else {
                  inputs.current.delete(page.id);
                }
              }}
              onTextChange={onTextChange}
              onStrokeComplete={onStrokeComplete}
              onErase={onErase}
              onActivate={onActivePageChange}
              onLayout={(pageId, event) => {
                const { y, height } = event.nativeEvent.layout;
                layouts.current.set(pageId, { y, height });
                if (pendingScroll.current === pageId) {
                  scrollTo(pageId);
                }
              }}
            />
          ))}
          {addPill('bottom')}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  workspace: {
    flex: 1,
  },
  content: {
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
