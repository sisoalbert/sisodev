import type { NoteEngine } from '@/hooks/use-note-engine';
import type { InkEdit, PenType, Stroke } from '@/lib/canvas-note';

/** What a gesture on the page does. The pen covers every `PenType`, the highlighter included. */
export type SketchTool = 'pen' | 'eraser' | 'lasso';

/** The pen in hand: its type, colour and width (page units). */
export type Brush = { tool: PenType; color: string; width: number };

/** `stroke` removes whole strokes it touches; `area` cuts away only what it passes over. */
export type EraserMode = 'stroke' | 'area';
export type EraserSettings = { mode: EraserMode; size: number };

/** A two-finger drag on a page: `dy` is the total vertical distance since `start`. */
export type PanScrollPhase = 'start' | 'move' | 'end';

export type NoteSketchPadProps = {
  /** Saved strokes of this page, in page units. */
  strokes: readonly Stroke[];
  /** Page size in pixels; strokes scale by `width / PAGE_WIDTH`. */
  width: number;
  height: number;
  /** `null` renders the ink without taking input (keyboard tool, reading mode, thumbnails). */
  tool: SketchTool | null;
  brush: Brush;
  eraser: EraserSettings;
  /** Snap pen strokes that look like lines, rectangles, triangles or ellipses. */
  autoShape: boolean;
  engine: NoteEngine;
  /**
   * Draw with a Skia canvas (native only). A Skia canvas is a GPU surface, so only pages near
   * the one being used get it; the rest, and thumbnails, use the cheaper SVG image.
   */
  skia?: boolean;
  /** Stroke ids selected with the lasso on this page, or `null`. */
  selection: ReadonlySet<string> | null;
  /** A gesture changed the ink (one undo step). */
  onInkEdit?: (edit: InkEdit) => void;
  /** The lasso selected strokes (`null` clears the selection). */
  onSelect?: (ids: ReadonlySet<string> | null) => void;
  /** The page was touched; make it the active page. */
  onActivate?: () => void;
  /**
   * Set while the list cannot scroll by itself (a drawing tool on a touch screen): two fingers
   * on the page scroll the list through this instead of drawing.
   */
  onPanScroll?: (phase: PanScrollPhase, dy: number) => void;
};
