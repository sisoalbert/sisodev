import { StyleSheet, Text, View } from 'react-native';

import { type Brush, type EraserSettings, NoteSketchPad, type SketchTool } from '@/components/note-sketch-pad';
import type { PanScrollPhase } from '@/components/note-sketch-pad.types';
import { NoteIcon } from '@/components/notes/note-icons';
import { Pressable } from '@/components/pressable';
import type { NoteEngine } from '@/hooks/use-note-engine';
import { type InkBlock, type InkEdit, PAGE_WIDTH } from '@/lib/canvas-note';

const ACCENT = '#2563EB';

/** What the note screen lets a sketch block do; one object so it can be passed down as is. */
export type SketchActions = {
  /** The block being drawn in: the page ink layer is off and this block takes the pen. */
  editingInkId: string | null;
  /** Lasso selection inside a block, or `null`. */
  selection: { inkId: string; ids: ReadonlySet<string> } | null;
  onEdit: (pageId: string, inkId: string) => void;
  onDone: () => void;
  onInkEdit: (inkId: string, edit: InkEdit) => void;
  onSelect: (pageId: string, inkId: string, ids: ReadonlySet<string> | null) => void;
  onGrow: (inkId: string) => void;
  onDelete: (pageId: string, inkId: string) => void;
};

type Props = {
  pageId: string;
  block: InkBlock;
  /** Width in pixels: the text column of the page. */
  width: number;
  /** Drawing tool for this block while it is being edited. */
  tool: SketchTool | null;
  brush: Brush;
  eraser: EraserSettings;
  autoShape: boolean;
  engine: NoteEngine;
  skia: boolean;
  readMode: boolean;
  actions: SketchActions;
  onActivate: () => void;
  onPanScroll?: (phase: PanScrollPhase, dy: number) => void;
};

/**
 * A sketch inside the text flow: a box of `block.height` units that holds its own strokes.
 * Tapping it (with the keyboard tool) opens it for drawing; while open, the box has a bar with
 * Done, Add space and Delete, and the page's own ink layer is switched off so the pen lands here.
 */
export function SketchBlock({
  pageId,
  block,
  width,
  tool,
  brush,
  eraser,
  autoShape,
  engine,
  skia,
  readMode,
  actions,
  onActivate,
  onPanScroll,
}: Props) {
  const scale = width / PAGE_WIDTH;
  const height = Math.max(1, block.height * scale);
  const editing = !readMode && actions.editingInkId === block.id;
  const selection = actions.selection?.inkId === block.id ? actions.selection.ids : null;

  return (
    <View style={[styles.wrap, { width }]}>
      {editing ? (
        <View style={styles.bar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Finish sketch"
            onPress={actions.onDone}
            style={({ pressed }) => [styles.barButton, styles.done, pressed && styles.pressed]}>
            <NoteIcon name="check" size={14} color="#FFFFFF" />
            <Text style={styles.doneText}>Done</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Make the sketch taller"
            onPress={() => actions.onGrow(block.id)}
            style={({ pressed }) => [styles.barButton, pressed && styles.pressed]}>
            <NoteIcon name="plus" size={14} color="#2B2F36" />
            <Text style={styles.barText}>Add space</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            haptic="warning"
            accessibilityLabel="Delete the sketch"
            onPress={() => actions.onDelete(pageId, block.id)}
            style={({ pressed }) => [styles.barButton, pressed && styles.pressed]}>
            <NoteIcon name="trash" size={14} color="#B42318" />
            <Text style={[styles.barText, styles.danger]}>Delete</Text>
          </Pressable>
        </View>
      ) : null}

      <View
        style={[
          styles.box,
          { width, height },
          readMode ? null : editing ? styles.boxEditing : styles.boxIdle,
        ]}>
        <NoteSketchPad
          strokes={block.strokes}
          width={width}
          height={height}
          tool={editing ? tool : null}
          brush={brush}
          eraser={eraser}
          autoShape={autoShape}
          engine={engine}
          skia={skia}
          selection={selection}
          onInkEdit={(edit) => actions.onInkEdit(block.id, edit)}
          onSelect={(ids) => actions.onSelect(pageId, block.id, ids)}
          onActivate={onActivate}
          onPanScroll={editing ? onPanScroll : undefined}
        />
        {!editing && !readMode ? (
          // Sits under the page's ink layer, so it only gets taps while the keyboard tool is
          // in hand (the ink layer is off then).
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Edit sketch"
            onPress={() => actions.onEdit(pageId, block.id)}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginVertical: 8,
  },
  box: {
    overflow: 'hidden',
    borderRadius: 8,
    backgroundColor: 'transparent',
  },
  boxIdle: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#D5D8DD',
  },
  boxEditing: {
    borderWidth: 1.5,
    borderColor: ACCENT,
    backgroundColor: 'rgba(37, 99, 235, 0.04)',
  },
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 6,
  },
  barButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 15,
    backgroundColor: '#F2F3F5',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#D5D8DD',
  },
  done: {
    backgroundColor: ACCENT,
    borderColor: ACCENT,
  },
  doneText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  barText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#2B2F36',
  },
  danger: {
    color: '#B42318',
  },
  pressed: {
    opacity: 0.6,
  },
});
