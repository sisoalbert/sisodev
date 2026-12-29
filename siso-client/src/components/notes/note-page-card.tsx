import { useState } from 'react';
import { type LayoutChangeEvent, StyleSheet, Text, View } from 'react-native';

import { type Brush, type EraserSettings, NoteSketchPad, type SketchTool } from '@/components/note-sketch-pad';
import type { PanScrollPhase } from '@/components/note-sketch-pad.types';
import { PageBody, type PageEditorHandle } from '@/components/notes/page-body';
import type { StyleState } from '@/components/notes/rich-page-editor';
import type { ImageActions } from '@/components/notes/image-block';
import type { SketchActions } from '@/components/notes/sketch-block';
import type { NoteTool } from '@/components/notes/note-side-toolbar';
import type { NoteEngine } from '@/hooks/use-note-engine';
import {
  type InkBlock,
  type InkEdit,
  type NotePage,
  PAGE_HEIGHT,
  PAGE_PADDING,
  PAGE_WIDTH,
  TEXT_FONT_SIZE,
  TEXT_LINE_HEIGHT,
} from '@/lib/canvas-note';
import type { AssetRef } from '@/lib/note-assets';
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
  /** Lasso selection on this page's own ink, or `null`. */
  selection: ReadonlySet<string> | null;
  /** The note's sketch blocks, and what a block can do. */
  inks: Record<string, InkBlock>;
  sketch: SketchActions;
  /** The note's photos, and what a photo block can do. */
  assets: Record<string, AssetRef>;
  image: ImageActions;
  readMode: boolean;
  engine: NoteEngine;
  active: boolean;
  /** Draw this page's ink with Skia (pages near the one in use). */
  skia: boolean;
  /** Hands the page's rich text editor to the list (null on unmount) so the format bar can use it. */
  onEditorReady: (pageId: string, editor: PageEditorHandle | null) => void;
  onFormatState: (pageId: string, state: StyleState) => void;
  onMarkdownChange: (pageId: string, markdown: string) => void;
  onInkEdit: (pageId: string, edit: InkEdit) => void;
  onSelect: (pageId: string, ids: ReadonlySet<string> | null) => void;
  /** How far the text runs past the bottom of an A4 page, in page units (0 when it fits). */
  onOverflow: (pageId: string, units: number) => void;
  onBackspaceAtStart: (pageId: string) => boolean;
  onPanScroll?: (phase: PanScrollPhase, dy: number) => void;
  onActivate: (pageId: string) => void;
  onLayout?: (pageId: string, event: LayoutChangeEvent) => void;
};

/**
 * One sheet of paper: the keyboard text layer below, the ink layer on top, and a `n/N` counter.
 * Everything scales with the page width, so text and ink keep their positions on any screen.
 * A page is A4 (1 : 1.414). Text typed past the bottom moves to the next page (`use-page-flow.ts`);
 * the page only grows taller for what cannot move: ink, one very long paragraph, or a note whose
 * page breaks were made on a device that wraps a little differently.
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
  inks,
  sketch,
  assets,
  image,
  readMode,
  engine,
  active,
  skia,
  onEditorReady,
  onFormatState,
  onMarkdownChange,
  onInkEdit,
  onSelect,
  onOverflow,
  onBackspaceAtStart,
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
  // While a sketch block on this page is open, the pen draws in it and the page layer is off.
  const editingHere = sketch.editingInkId !== null && page.markdown.includes(sketch.editingInkId);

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
        onLayout={(event) => {
          const measured = event.nativeEvent.layout.height;
          setContentHeight(measured);
          onOverflow(page.id, Math.max(0, (measured - minTextHeight) / scale));
        }}
        style={[
          styles.text,
          {
            top: padding,
            left: padding,
            right: padding,
            minHeight: minTextHeight,
            // Only the text editors and the sketch buttons take touches; the pen layer is above.
            pointerEvents: 'box-none',
          },
        ]}>
        <PageBody
          page={page}
          inks={inks}
          assets={assets}
          contentWidth={width - padding * 2}
          fontSize={TEXT_FONT_SIZE * scale}
          lineHeight={TEXT_LINE_HEIGHT * scale}
          color={PAPER_INK}
          typing={typing}
          readMode={readMode}
          showPlaceholder={index === 0 && typing}
          blockTool={inkTool}
          brush={brush}
          eraser={eraser}
          autoShape={autoShape}
          engine={engine}
          skia={skia}
          sketch={sketch}
          image={image}
          onMarkdownChange={onMarkdownChange}
          onFormatState={onFormatState}
          onEditorReady={onEditorReady}
          onActivate={() => onActivate(page.id)}
          onBackspaceAtStart={onBackspaceAtStart}
          onPanScroll={onPanScroll}
        />
      </View>

      <NoteSketchPad
        strokes={page.strokes}
        width={width}
        height={height}
        tool={editingHere ? null : inkTool}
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
