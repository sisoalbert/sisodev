import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { NoteSketchPadProps } from '@/components/note-sketch-pad.types';
import { useInkInput } from '@/hooks/use-ink-input';
import { PAGE_WIDTH, type Stroke, type StrokePoint } from '@/lib/canvas-note';
import {
  isEvenLine,
  liveOutlinePath,
  PEN_OPACITY,
  renderOrder,
  safeColor,
  strokeCenterPath,
  strokeOutlinePath,
} from '@/lib/ink-render';

export type { Brush, EraserSettings, NoteSketchPadProps, SketchTool } from '@/components/note-sketch-pad.types';

const SELECTION_COLOR = '#2563EB';

/**
 * Once a pen (stylus) has touched any page, fingers stop drawing and scroll instead (palm
 * rejection), the same split as the S Pen surface on Android.
 */
let penSeen = false;

const path2dCache = new WeakMap<Stroke, Path2D>();

/** Draws one stroke; the context is already scaled to page units. */
function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, live = false) {
  ctx.globalAlpha = PEN_OPACITY[stroke.tool];
  const color = safeColor(stroke.color);
  if (isEvenLine(stroke)) {
    ctx.strokeStyle = color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke(new Path2D(strokeCenterPath(stroke.points)));
    return;
  }
  let path = live ? undefined : path2dCache.get(stroke);
  if (!path) {
    path = new Path2D(live ? liveOutlinePath(stroke) : strokeOutlinePath(stroke));
    if (!live) {
      path2dCache.set(stroke, path);
    }
  }
  ctx.fillStyle = color;
  ctx.fill(path);
}

function drawLasso(ctx: CanvasRenderingContext2D, points: readonly StrokePoint[], scale: number) {
  if (points.length < 2) {
    return;
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = SELECTION_COLOR;
  ctx.lineWidth = 1.5 / scale;
  ctx.setLineDash([5 / scale, 4 / scale]);
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (const [x, y] of points.slice(1)) {
    ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

/** One page's ink on web: an HTML canvas driven by pointer events (mouse, touch, pen). */
export function NoteSketchPad({
  strokes,
  width,
  height,
  tool,
  brush,
  eraser,
  autoShape,
  selection,
  onInkEdit,
  onSelect,
  onActivate,
}: NoteSketchPadProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scale = width / PAGE_WIDTH;
  const activePointer = useRef<number | null>(null);
  const [allowFingerScroll, setAllowFingerScroll] = useState(penSeen);

  const { begin, move, end, preview, visible, selectedStrokes, selectionBox } = useInkInput({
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
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pixelWidth, pixelHeight);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);

    const selected = selection ?? null;
    for (const stroke of renderOrder(visible)) {
      if (!selected?.has(stroke.id)) {
        drawStroke(ctx, stroke);
      }
    }
    if (selected && selectedStrokes.length > 0) {
      const offset = preview.offset ?? { dx: 0, dy: 0 };
      ctx.save();
      ctx.translate(offset.dx, offset.dy);
      for (const stroke of renderOrder(selectedStrokes)) {
        drawStroke(ctx, stroke);
      }
      ctx.restore();
    }
    if (preview.live) {
      drawStroke(ctx, preview.live, true);
    }
    if (preview.lasso) {
      drawLasso(ctx, preview.lasso, scale);
    }
    ctx.globalAlpha = 1;
  }, [visible, selection, selectedStrokes, preview, width, height, scale]);

  const positionOf = (event: PointerEvent | React.PointerEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return {
      x: event.clientX - (rect?.left ?? 0),
      y: event.clientY - (rect?.top ?? 0),
      // Mice report 0.5 while pressed and 0 otherwise; treat both as "no pressure data".
      pressure: event.pointerType === 'pen' ? event.pressure : 0.5,
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'pen' && !penSeen) {
      penSeen = true;
      setAllowFingerScroll(true);
    }
    if (!tool) {
      onActivate?.();
      return;
    }
    if (activePointer.current !== null) {
      return;
    }
    if (event.pointerType === 'touch' && penSeen) {
      onActivate?.();
      return; // Palm / finger: let it scroll.
    }
    if (event.button !== 0 && event.button !== 5 && event.pointerType === 'mouse') {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointer.current = event.pointerId;
    const { x, y, pressure } = positionOf(event);
    // A pen's eraser end (button 5) erases whatever tool is selected.
    begin(x, y, pressure, event.button === 5);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointer.current !== event.pointerId) {
      return;
    }
    // Coalesced events keep fast pen strokes smooth.
    const events = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const item of events.length > 0 ? events : [event.nativeEvent]) {
      const { x, y, pressure } = positionOf(item);
      move(x, y, pressure);
    }
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointer.current !== event.pointerId) {
      return;
    }
    activePointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    end();
  };

  const interactive = tool !== null;
  const offset = preview.offset ?? { dx: 0, dy: 0 };
  const cursor =
    tool === 'eraser' ? 'cell' : tool === 'lasso' ? 'crosshair' : interactive ? 'crosshair' : 'default';

  return (
    <View style={[StyleSheet.absoluteFill, { width, height, pointerEvents: interactive ? 'auto' : 'none' }]}>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        style={{
          position: 'absolute',
          inset: 0,
          width,
          height,
          touchAction: interactive ? (allowFingerScroll ? 'pan-y' : 'none') : 'auto',
          cursor,
          pointerEvents: interactive ? 'auto' : 'none',
        }}
      />
      {selectionBox ? (
        <View
          style={[
            styles.selectionBox,
            {
              left: (selectionBox.minX - 8 + offset.dx) * scale,
              top: (selectionBox.minY - 8 + offset.dy) * scale,
              width: (selectionBox.maxX - selectionBox.minX + 16) * scale,
              height: (selectionBox.maxY - selectionBox.minY + 16) * scale,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  selectionBox: {
    position: 'absolute',
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: SELECTION_COLOR,
    borderRadius: 4,
    pointerEvents: 'none',
  },
});
