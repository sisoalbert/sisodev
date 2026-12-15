/**
 * The pens in the note editor's toolbar and their settings. Settings live for the app session
 * (module state), so reopening a note keeps the pen you last used.
 */

import type { Brush, EraserSettings } from '@/components/note-sketch-pad.types';
import {
  ERASER_SIZES,
  HIGHLIGHTER_COLORS,
  INK_COLORS,
  PEN_SIZES,
  type PenType,
} from '@/lib/canvas-note';

/** Writing pens; the highlighter is its own tool. */
export type WritingPen = Exclude<PenType, 'highlighter'>;
export const WRITING_PENS: readonly { type: WritingPen; label: string }[] = [
  { type: 'pen', label: 'Ballpoint' },
  { type: 'fountain', label: 'Fountain pen' },
  { type: 'pencil', label: 'Pencil' },
];

export type PenSettings = {
  pen: { type: WritingPen; color: string; size: number };
  highlighter: { color: string; size: number };
  eraser: EraserSettings & { sizeIndex: number };
  /** Snap strokes that look like lines, rectangles, triangles or ellipses. */
  autoShape: boolean;
};

export const DEFAULT_PEN_SETTINGS: PenSettings = {
  pen: { type: 'pen', color: INK_COLORS[0].value, size: 1 },
  highlighter: { color: HIGHLIGHTER_COLORS[0].value, size: 1 },
  eraser: { mode: 'stroke', size: ERASER_SIZES[1], sizeIndex: 1 },
  autoShape: false,
};

let remembered: PenSettings = DEFAULT_PEN_SETTINGS;

export function rememberedPenSettings(): PenSettings {
  return remembered;
}

export function rememberPenSettings(settings: PenSettings): void {
  remembered = settings;
}

/** The brush the pen or highlighter tool draws with. */
export function brushFor(settings: PenSettings, highlighter: boolean): Brush {
  if (highlighter) {
    const sizes = PEN_SIZES.highlighter;
    return {
      tool: 'highlighter',
      color: settings.highlighter.color,
      width: sizes[Math.min(sizes.length - 1, settings.highlighter.size)],
    };
  }
  const sizes = PEN_SIZES[settings.pen.type];
  return {
    tool: settings.pen.type,
    color: settings.pen.color,
    width: sizes[Math.min(sizes.length - 1, settings.pen.size)],
  };
}
