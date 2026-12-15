import type { NoteEngine } from '@/hooks/use-note-engine';
import type { Stroke } from '@/lib/canvas-note';

export type SketchTool = 'pen' | 'eraser';

export type NoteSketchPadProps = {
  /** Saved strokes of this page, in page units. */
  strokes: readonly Stroke[];
  /** Page size in pixels; strokes scale by `width / PAGE_WIDTH`. */
  width: number;
  height: number;
  /** `null` renders the ink without taking input (keyboard tool, reading mode, thumbnails). */
  tool: SketchTool | null;
  color: string;
  engine: NoteEngine;
  /** A pen stroke finished; append it to the page. */
  onStrokeComplete?: (stroke: Stroke) => void;
  /** An eraser gesture finished and removed these strokes (one undo step). */
  onErase?: (strokeIds: ReadonlySet<string>) => void;
  /** The page was touched; make it the active page. */
  onActivate?: () => void;
};
