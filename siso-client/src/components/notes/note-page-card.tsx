import { useState } from 'react';
import { type LayoutChangeEvent, StyleSheet, Text, View } from 'react-native';

import { type Brush, type EraserSettings, NoteSketchPad, type SketchTool } from '@/components/note-sketch-pad';
import type { PanScrollPhase } from '@/components/note-sketch-pad.types';
import { type PageEditorInstance, RichPageEditor, type StyleState } from '@/components/notes/rich-page-editor';
import type { NoteTool } from '@/components/notes/note-side-toolbar';
import type { NoteEngine } from '@/hooks/use-note-engine';
import {
  type InkEdit,
  type NotePage,
  PAGE_HEIGHT,
  PAGE_PADDING,
  PAGE_WIDTH,
  TEXT_FONT_SIZE,
  TEXT_LINE_HEIGHT,
} from '@/lib/canvas-note';
import { lowestInk } from '@/lib/ink-geometry';

export const PAPER_COLOR = '#FFFFFF';
export const PAPER_INK = '#111111';

type Props = {
  page: NotePage;
  index: number;
  total: number;
  /** Page width in pixels. */
  width: number;
  tool: NoteTool;
  brush: Brush;
  eraser: EraserSettings;
  autoShape: boolean;
  /** Lasso selection on this page, or `null`. */
  selection: ReadonlySet<string> | null;
  readMode: boolean;
  engine: NoteEngine;
  active: boolean;
  /** Draw this page's ink with Skia (pages near the one in use). */
  skia: boolean;
  /** Hands the page's rich text editor to the list (null on unmount) so the format bar can use it. */
  onEditorReady: (pageId: string, editor: PageEditorInstance | null) => void;
  onFormatState: (pageId: string, state: StyleState) => void;
  onMarkdownChange: (pageId: string, markdown: string) => void;
  onInkEdit: (pageId: string, edit: InkEdit) => void;
  onSelect: (pageId: string, ids: ReadonlySet<string> | null) => void;
  onPanScroll?: (phase: PanScrollPhase, dy: number) => void;
  onActivate: (pageId: string) => void;
  onLayout?: (pageId: string, event: LayoutChangeEvent) => void;
};

/**
 * One sheet of paper: the keyboard text layer below, the ink layer on top, and a `n/N` counter.
 * Everything scales with the page width, so text and ink keep their positions on any screen.
 * A page is A4 (1 : 1.414) and grows taller when its text or ink runs past the bottom.
 */
export function NotePageCard({
  page,
  index,
  total,
  width,
  tool,
  brush,
  eraser,
  autoShape,
  selection,
  readMode,
  engine,
  active,
  skia,
  onEditorReady,
  onFormatState,
  onMarkdownChange,
  onInkEdit,
  onSelect,
  onPanScroll,
  onActivate,
  onLayout,
}: Props) {
  const scale = width / PAGE_WIDTH;
  const padding = PAGE_PADDING * scale;
  const minTextHeight = PAGE_HEIGHT * scale - padding * 2;
  const [contentHeight, setContentHeight] = useState(0);

  // The editor sizes itself to its text; the box around it never gets shorter than a blank A4.
  const textHeight = Math.max(minTextHeight, contentHeight);
  const height = Math.max(textHeight + padding * 2, (lowestInk(page.strokes) + PAGE_PADDING) * scale);

  const typing = tool === 'keyboard' && !readMode;
  const inkTool: SketchTool | null =
    readMode || tool === 'keyboard' ? null : tool === 'highlighter' ? 'pen' : tool;

  return (
    <View
      onLayout={onLayout ? (event) => onLayout(page.id, event) : undefined}
      onTouchStart={() => onActivate(page.id)}
      style={[
        styles.page,
        { width, height },
        active && total > 1 && !readMode && styles.activePage,
      ]}>
      <View
        onLayout={(event) => setContentHeight(event.nativeEvent.layout.height)}
        style={[
          styles.text,
          {
            top: padding,
            left: padding,
            right: padding,
            minHeight: minTextHeight,
            pointerEvents: typing ? 'auto' : 'none',
          },
        ]}>
        <RichPageEditor
          markdown={page.markdown}
          onChangeMarkdown={(markdown) => onMarkdownChange(page.id, markdown)}
          onChangeState={(state) => onFormatState(page.id, state)}
          onFocus={() => onActivate(page.id)}
          onReady={(editor) => onEditorReady(page.id, editor)}
          editable={!readMode}
          placeholder={index === 0 && typing ? 'Start writing…' : undefined}
          fontSize={TEXT_FONT_SIZE * scale}
          lineHeight={TEXT_LINE_HEIGHT * scale}
          color={PAPER_INK}
          style={{ minHeight: minTextHeight }}
        />
      </View>

      <NoteSketchPad
        strokes={page.strokes}
        width={width}
        height={height}
        tool={inkTool}
        brush={brush}
        eraser={eraser}
        autoShape={autoShape}
        engine={engine}
        skia={skia}
        selection={selection}
        onInkEdit={(edit) => onInkEdit(page.id, edit)}
        onSelect={(ids) => onSelect(page.id, ids)}
        onPanScroll={onPanScroll}
        onActivate={() => onActivate(page.id)}
      />

      <Text style={styles.counter}>
        {index + 1}/{total}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    backgroundColor: PAPER_COLOR,
    overflow: 'hidden',
    boxShadow: '0 1px 4px rgba(0, 0, 0, 0.08)',
  },
  activePage: {
    outlineColor: '#C7CBD1',
    outlineWidth: 1,
    outlineStyle: 'solid',
  },
  text: {
    position: 'absolute',
  },
  counter: {
    position: 'absolute',
    right: 14,
    bottom: 10,
    fontSize: 12,
    color: '#9E9E9E',
    pointerEvents: 'none',
  },
});
