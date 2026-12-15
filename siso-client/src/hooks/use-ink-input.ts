import { useCallback, useMemo, useRef, useState } from 'react';

import type { NoteSketchPadProps } from '@/components/note-sketch-pad.types';
import {
  appendPoint,
  newId,
  type Stroke,
  type StrokePoint,
  toStrokePoint,
} from '@/lib/canvas-note';
import {
  boxContains,
  eraseArea,
  strokesBox,
  strokesHitBy,
  strokesInLasso,
  translateStroke,
} from '@/lib/ink-geometry';
import { recognizeShape } from '@/lib/ink-shapes';

/** Taps inside the selection box (or this close to it, in page units) drag the selection. */
const SELECTION_GRAB_MARGIN = 16;

type Mode = 'pen' | 'eraser' | 'lasso' | 'move';

/** What a gesture in progress shows before it is committed. */
export type InkPreview = {
  /** The pen stroke being drawn. */
  live: Stroke | null;
  /** The lasso loop being drawn, in page units. */
  lasso: StrokePoint[] | null;
  /** Strokes the eraser has taken away so far. */
  hidden: ReadonlySet<string>;
  /** Pieces the area eraser left of the strokes it cut. */
  added: readonly Stroke[];
  /** How far the selection is being dragged, in page units. */
  offset: { dx: number; dy: number } | null;
};

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_PREVIEW: InkPreview = { live: null, lasso: null, hidden: EMPTY_SET, added: [], offset: null };

type Options = Pick<
  NoteSketchPadProps,
  'strokes' | 'width' | 'tool' | 'brush' | 'eraser' | 'autoShape' | 'selection' | 'onInkEdit' | 'onSelect' | 'onActivate'
> & {
  /** The S Pen canvas draws its own live line; skip ours. */
  nativeLiveInk?: boolean;
};

/**
 * Turns pointer input on one page into ink edits, the same way on every surface: the native
 * pads (touch responder, S Pen canvas) and the web canvas feed it pixel positions, and render
 * `preview` while a gesture is in progress.
 */
export function useInkInput({
  strokes,
  width,
  tool,
  brush,
  eraser,
  autoShape,
  selection,
  onInkEdit,
  onSelect,
  onActivate,
  nativeLiveInk = false,
}: Options) {
  const [preview, setPreview] = useState<InkPreview>(EMPTY_PREVIEW);
  const modeRef = useRef<Mode | null>(null);
  const pointsRef = useRef<StrokePoint[]>([]);
  const lastRef = useRef<StrokePoint | null>(null);
  const startRef = useRef<StrokePoint | null>(null);
  const offsetRef = useRef({ dx: 0, dy: 0 });
  /** Eraser state: ids of saved strokes removed, and the current cut pieces by id. */
  const removedRef = useRef<Set<string>>(new Set());
  const piecesRef = useRef<Map<string, Stroke>>(new Map());

  const selectedStrokes = useMemo(
    () => (selection ? strokes.filter((stroke) => selection.has(stroke.id)) : []),
    [strokes, selection]
  );
  const selectionBox = useMemo(() => strokesBox(selectedStrokes), [selectedStrokes]);

  const working = useCallback(
    () => [
      ...strokes.filter((stroke) => !removedRef.current.has(stroke.id)),
      ...piecesRef.current.values(),
    ],
    [strokes]
  );

  const publishEraser = useCallback(() => {
    setPreview({
      ...EMPTY_PREVIEW,
      hidden: new Set(removedRef.current),
      added: [...piecesRef.current.values()],
    });
  }, []);

  /** Erases at one point in page units. Returns whether anything changed. */
  const eraseAt = useCallback(
    (x: number, y: number): boolean => {
      if (eraser.mode === 'stroke') {
        const hits = strokesHitBy(strokes, x, y, removedRef.current, eraser.size);
        hits.forEach((id) => removedRef.current.add(id));
        return hits.length > 0;
      }
      const cut = eraseArea(working(), x, y, eraser.size);
      if (!cut) {
        return false;
      }
      for (const id of cut.removed) {
        if (piecesRef.current.has(id)) {
          piecesRef.current.delete(id);
        } else {
          removedRef.current.add(id);
        }
      }
      for (const piece of cut.added) {
        piecesRef.current.set(piece.id, piece);
      }
      return true;
    },
    [eraser, strokes, working]
  );

  /** Erases along the segment from the last position, so fast moves leave no gaps. */
  const eraseTo = useCallback(
    (point: StrokePoint) => {
      const last = lastRef.current ?? point;
      const steps = Math.max(1, Math.ceil(Math.hypot(point[0] - last[0], point[1] - last[1]) / (eraser.size / 2)));
      let changed = false;
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        changed = eraseAt(last[0] + (point[0] - last[0]) * t, last[1] + (point[1] - last[1]) * t) || changed;
      }
      lastRef.current = point;
      if (changed) {
        publishEraser();
      }
    },
    [eraseAt, eraser.size, publishEraser]
  );

  const begin = useCallback(
    (x: number, y: number, pressure: number, eraserTip = false) => {
      onActivate?.();
      if (!tool) {
        return;
      }
      const point = toStrokePoint(x, y, pressure, width);
      const mode: Mode = eraserTip ? 'eraser' : tool;
      lastRef.current = point;
      startRef.current = point;

      if (mode === 'lasso' && selectionBox && boxContains(selectionBox, point[0], point[1], SELECTION_GRAB_MARGIN)) {
        modeRef.current = 'move';
        offsetRef.current = { dx: 0, dy: 0 };
        setPreview({ ...EMPTY_PREVIEW, offset: { dx: 0, dy: 0 } });
        return;
      }
      if (selection && mode !== 'eraser') {
        onSelect?.(null); // Drawing or a new lasso starts a new selection.
      }
      modeRef.current = mode;
      if (mode === 'pen') {
        pointsRef.current = [point];
        if (!nativeLiveInk) {
          setPreview({ ...EMPTY_PREVIEW, live: { id: 'live', ...brush, points: [point] } });
        }
      } else if (mode === 'lasso') {
        pointsRef.current = [point];
        setPreview({ ...EMPTY_PREVIEW, lasso: [point] });
      } else {
        removedRef.current = new Set();
        piecesRef.current = new Map();
        if (eraseAt(point[0], point[1])) {
          publishEraser();
        }
      }
    },
    [tool, width, brush, selection, selectionBox, nativeLiveInk, eraseAt, publishEraser, onActivate, onSelect]
  );

  const move = useCallback(
    (x: number, y: number, pressure: number) => {
      const mode = modeRef.current;
      if (!mode) {
        return;
      }
      const point = toStrokePoint(x, y, pressure, width);
      if (mode === 'pen') {
        if (appendPoint(pointsRef.current, point) && !nativeLiveInk) {
          setPreview({ ...EMPTY_PREVIEW, live: { id: 'live', ...brush, points: [...pointsRef.current] } });
        }
      } else if (mode === 'lasso') {
        if (appendPoint(pointsRef.current, point)) {
          setPreview({ ...EMPTY_PREVIEW, lasso: [...pointsRef.current] });
        }
      } else if (mode === 'move') {
        const start = startRef.current ?? point;
        offsetRef.current = { dx: point[0] - start[0], dy: point[1] - start[1] };
        setPreview({ ...EMPTY_PREVIEW, offset: { ...offsetRef.current } });
      } else {
        eraseTo(point);
      }
    },
    [width, brush, nativeLiveInk, eraseTo]
  );

  const end = useCallback(() => {
    const mode = modeRef.current;
    modeRef.current = null;
    if (mode === 'pen' && pointsRef.current.length > 0) {
      let stroke: Stroke = { id: newId(), ...brush, points: pointsRef.current };
      if (autoShape && brush.tool !== 'highlighter') {
        const shape = recognizeShape(stroke.points);
        if (shape) {
          stroke = { ...stroke, points: shape.points, shape: shape.kind };
        }
      }
      onInkEdit?.({ add: [stroke] });
    } else if (mode === 'eraser' && (removedRef.current.size > 0 || piecesRef.current.size > 0)) {
      onInkEdit?.({ remove: new Set(removedRef.current), add: [...piecesRef.current.values()] });
    } else if (mode === 'lasso') {
      const ids = strokesInLasso(strokes, pointsRef.current);
      onSelect?.(ids.length > 0 ? new Set(ids) : null);
    } else if (mode === 'move') {
      const { dx, dy } = offsetRef.current;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
        onInkEdit?.({
          replace: new Map(selectedStrokes.map((stroke) => [stroke.id, translateStroke(stroke, dx, dy)])),
        });
      }
    }
    pointsRef.current = [];
    lastRef.current = null;
    startRef.current = null;
    removedRef.current = new Set();
    piecesRef.current = new Map();
    setPreview(EMPTY_PREVIEW);
  }, [brush, autoShape, strokes, selectedStrokes, onInkEdit, onSelect]);

  /** Drops the gesture in progress without changing the ink (a second finger arrived). */
  const cancel = useCallback(() => {
    modeRef.current = null;
    pointsRef.current = [];
    lastRef.current = null;
    startRef.current = null;
    removedRef.current = new Set();
    piecesRef.current = new Map();
    setPreview(EMPTY_PREVIEW);
  }, []);

  /** Strokes as they look right now: saved ink with the eraser's work in progress applied. */
  const visible = useMemo(() => {
    if (preview.hidden.size === 0 && preview.added.length === 0) {
      return strokes;
    }
    return [...strokes.filter((stroke) => !preview.hidden.has(stroke.id)), ...preview.added];
  }, [strokes, preview.hidden, preview.added]);

  return { begin, move, end, cancel, preview, visible, selectedStrokes, selectionBox };
}
