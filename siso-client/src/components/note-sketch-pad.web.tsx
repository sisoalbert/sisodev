import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { NoteSketchPadProps } from '@/components/note-sketch-pad.types';
import {
  appendPoint,
  newId,
  PAGE_WIDTH,
  PEN_WIDTH,
  type StrokePoint,
  strokesHitBy,
  toStrokePoint,
} from '@/lib/canvas-note';

export type { NoteSketchPadProps, SketchTool } from '@/components/note-sketch-pad.types';

/**
 * Once a pen (stylus) has touched any page, fingers stop drawing and scroll instead (palm
 * rejection), the same split as the S Pen surface on Android.
 */
let penSeen = false;

/** Traces the same smoothed curve as `strokePath` (midpoint quadratic segments). */
function traceStroke(
  ctx: CanvasRenderingContext2D,
  points: readonly StrokePoint[],
  scale: number,
  color: string,
  width: number
) {
  if (points.length === 0) {
    return;
  }
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(0.75, width * scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const [first] = points;
  if (points.length === 1) {
    ctx.beginPath();
    ctx.arc(first[0] * scale, first[1] * scale, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(first[0] * scale, first[1] * scale);
  for (let i = 1; i < points.length - 1; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    ctx.quadraticCurveTo(x1 * scale, y1 * scale, ((x1 + x2) / 2) * scale, ((y1 + y2) / 2) * scale);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last[0] * scale, last[1] * scale);
  ctx.stroke();
}

/** One page's ink on web: an HTML canvas driven by pointer events (mouse, touch, pen). */
export function NoteSketchPad({
  strokes,
  width,
  height,
  tool,
  color,
  onStrokeComplete,
  onErase,
  onActivate,
}: NoteSketchPadProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scale = width / PAGE_WIDTH;
  const pointsRef = useRef<StrokePoint[]>([]);
  const erasedRef = useRef<Set<string>>(new Set());
  const activePointer = useRef<{ id: number; tool: 'pen' | 'eraser' } | null>(null);
  const [allowFingerScroll, setAllowFingerScroll] = useState(penSeen);

  const redraw = useCallback(
    (live?: readonly StrokePoint[]) => {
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
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const stroke of strokes) {
        if (!erasedRef.current.has(stroke.id)) {
          traceStroke(ctx, stroke.points, scale, stroke.color, stroke.width);
        }
      }
      if (live && live.length > 0) {
        traceStroke(ctx, live, scale, color, PEN_WIDTH);
      }
    },
    [strokes, width, height, scale, color]
  );

  useEffect(() => {
    redraw();
  }, [redraw]);

  const positionOf = (event: PointerEvent | React.PointerEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return {
      x: event.clientX - (rect?.left ?? 0),
      y: event.clientY - (rect?.top ?? 0),
      // Mice report 0.5 while pressed and 0 otherwise; treat both as "no pressure data".
      pressure: event.pointerType === 'pen' ? event.pressure : 0.5,
    };
  };

  const eraseAt = (x: number, y: number) => {
    const [ux, uy] = toStrokePoint(x, y, 0.5, width);
    const hits = strokesHitBy(strokes, ux, uy, erasedRef.current);
    if (hits.length > 0) {
      hits.forEach((id) => erasedRef.current.add(id));
      redraw();
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'pen' && !penSeen) {
      penSeen = true;
      setAllowFingerScroll(true);
    }
    onActivate?.();
    if (!tool || activePointer.current) {
      return;
    }
    if (event.pointerType === 'touch' && penSeen) {
      return; // Palm / finger: let it scroll.
    }
    if (event.button !== 0 && event.pointerType === 'mouse') {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    // A pen's eraser end (button 5) erases whatever tool is selected.
    const gestureTool = event.button === 5 ? 'eraser' : tool;
    activePointer.current = { id: event.pointerId, tool: gestureTool };
    const { x, y, pressure } = positionOf(event);
    if (gestureTool === 'pen') {
      pointsRef.current = [toStrokePoint(x, y, pressure, width)];
      redraw(pointsRef.current);
    } else {
      erasedRef.current = new Set();
      eraseAt(x, y);
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const active = activePointer.current;
    if (!active || active.id !== event.pointerId) {
      return;
    }
    // Coalesced events keep fast pen strokes smooth.
    const events = event.nativeEvent.getCoalescedEvents?.() ?? [event.nativeEvent];
    if (active.tool === 'pen') {
      let changed = false;
      for (const item of events.length > 0 ? events : [event.nativeEvent]) {
        const { x, y, pressure } = positionOf(item);
        changed = appendPoint(pointsRef.current, toStrokePoint(x, y, pressure, width)) || changed;
      }
      if (changed) {
        redraw(pointsRef.current);
      }
    } else {
      const { x, y } = positionOf(event);
      eraseAt(x, y);
    }
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const active = activePointer.current;
    if (!active || active.id !== event.pointerId) {
      return;
    }
    activePointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (active.tool === 'pen' && pointsRef.current.length > 0) {
      onStrokeComplete?.({ id: newId(), color, width: PEN_WIDTH, points: pointsRef.current });
    } else if (active.tool === 'eraser' && erasedRef.current.size > 0) {
      onErase?.(erasedRef.current);
    }
    pointsRef.current = [];
    erasedRef.current = new Set();
  };

  const interactive = tool !== null;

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
          cursor: tool === 'eraser' ? 'cell' : interactive ? 'crosshair' : 'default',
          pointerEvents: interactive ? 'auto' : 'none',
        }}
      />
    </View>
  );
}
