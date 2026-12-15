import { Image } from 'expo-image';
import { memo, type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { type GestureResponderEvent, PixelRatio, StyleSheet, View } from 'react-native';

import type { NoteSketchPadProps } from '@/components/note-sketch-pad.types';
import { SpenCanvasView } from '@/components/spen-canvas';
import {
  appendPoint,
  newId,
  PAGE_WIDTH,
  PEN_WIDTH,
  type Stroke,
  type StrokePoint,
  strokesHitBy,
  strokesSvgUri,
  toStrokePoint,
} from '@/lib/canvas-note';
import type { SpenCanvasPoint } from '@/lib/spen-types';

export type { NoteSketchPadProps, SketchTool } from '@/components/note-sketch-pad.types';

const TRANSPARENT = '#00000000';
const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * Draws strokes as plain views, one rotated rounded bar per segment. Used for the stroke being
 * drawn and for strokes the page image does not show yet; it needs no native drawing module.
 */
const SegmentInk = memo(function SegmentInk({
  strokes,
  scale,
}: {
  strokes: readonly Stroke[];
  scale: number;
}) {
  const bars: ReactNode[] = [];
  for (const stroke of strokes) {
    const w = Math.max(0.75, stroke.width * scale);
    const { points } = stroke;
    if (points.length === 1) {
      bars.push(
        <View
          key={`${stroke.id}-dot`}
          style={[
            styles.bar,
            {
              left: points[0][0] * scale - w / 2,
              top: points[0][1] * scale - w / 2,
              width: w,
              height: w,
              borderRadius: w / 2,
              backgroundColor: stroke.color,
            },
          ]}
        />
      );
      continue;
    }
    for (let i = 1; i < points.length; i += 1) {
      const x1 = points[i - 1][0] * scale;
      const y1 = points[i - 1][1] * scale;
      const x2 = points[i][0] * scale;
      const y2 = points[i][1] * scale;
      const length = Math.hypot(x2 - x1, y2 - y1) + w; // + w: round ends overlap at the joints
      bars.push(
        <View
          key={`${stroke.id}-${i}`}
          style={[
            styles.bar,
            {
              left: (x1 + x2) / 2 - length / 2,
              top: (y1 + y2) / 2 - w / 2,
              width: length,
              height: w,
              borderRadius: w / 2,
              backgroundColor: stroke.color,
              transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
            },
          ]}
        />
      );
    }
  }
  return bars;
});

/**
 * One page's ink on iOS and Android, built only from modules already in the app binary so it
 * ships over the air:
 * - Saved strokes render as one SVG image per page through `expo-image`. A hidden second image
 *   loads each new version and the visible one switches only once it is ready, so the ink never
 *   blinks. Strokes the visible image does not contain yet (or every stroke, if the image fails
 *   to load) are drawn with `SegmentInk`.
 * - Input comes from the native S Pen canvas (`engine === 'spen'`: stylus only, fingers scroll)
 *   or the touch responder (`engine === 'touch'`: a finger or Apple Pencil draws).
 * The web build uses `note-sketch-pad.web.tsx` (an HTML canvas) instead.
 */
export function NoteSketchPad({
  strokes,
  width,
  height,
  tool,
  color,
  engine,
  onStrokeComplete,
  onErase,
  onActivate,
}: NoteSketchPadProps) {
  const scale = width / PAGE_WIDTH;
  const [livePoints, setLivePoints] = useState<StrokePoint[] | null>(null);
  const [erased, setErased] = useState<ReadonlySet<string>>(EMPTY_SET);
  const [clearToken, setClearToken] = useState(0);
  const [shown, setShown] = useState<{ uri: string; ids: ReadonlySet<string> } | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const pointsRef = useRef<StrokePoint[]>([]);
  const erasedRef = useRef<Set<string>>(new Set());
  const offsetRef = useRef({ x: 0, y: 0 });
  const gestureToolRef = useRef<'pen' | 'eraser' | null>(null);

  const visible = useMemo(
    () => (erased.size === 0 ? strokes : strokes.filter((stroke) => !erased.has(stroke.id))),
    [strokes, erased]
  );
  const heightUnits = scale > 0 ? Math.ceil(height / scale) : 0;
  const pending = useMemo(
    () =>
      visible.length === 0 || heightUnits === 0
        ? null
        : { uri: strokesSvgUri(visible, heightUnits), ids: new Set(visible.map((s) => s.id)) },
    [visible, heightUnits]
  );
  const unrendered = useMemo(
    () => (imageFailed ? visible : visible.filter((stroke) => !shown?.ids.has(stroke.id))),
    [visible, shown, imageFailed]
  );

  const begin = useCallback(
    (x: number, y: number, pressure: number, eraserTip: boolean) => {
      onActivate?.();
      const mode = eraserTip ? 'eraser' : tool;
      gestureToolRef.current = mode;
      if (mode === 'pen') {
        pointsRef.current = [toStrokePoint(x, y, pressure, width)];
        if (engine !== 'spen') {
          setLivePoints([...pointsRef.current]);
        }
      } else if (mode === 'eraser') {
        erasedRef.current = new Set();
        const [ux, uy] = toStrokePoint(x, y, pressure, width);
        const hits = strokesHitBy(strokes, ux, uy, erasedRef.current);
        if (hits.length > 0) {
          hits.forEach((id) => erasedRef.current.add(id));
          setErased(new Set(erasedRef.current));
        }
      }
    },
    [tool, width, engine, strokes, onActivate]
  );

  const move = useCallback(
    (x: number, y: number, pressure: number) => {
      const mode = gestureToolRef.current;
      const point = toStrokePoint(x, y, pressure, width);
      if (mode === 'pen') {
        if (appendPoint(pointsRef.current, point) && engine !== 'spen') {
          setLivePoints([...pointsRef.current]);
        }
      } else if (mode === 'eraser') {
        const hits = strokesHitBy(strokes, point[0], point[1], erasedRef.current);
        if (hits.length > 0) {
          hits.forEach((id) => erasedRef.current.add(id));
          setErased(new Set(erasedRef.current));
        }
      }
    },
    [width, engine, strokes]
  );

  const end = useCallback(() => {
    const mode = gestureToolRef.current;
    gestureToolRef.current = null;
    if (mode === 'pen' && pointsRef.current.length > 0) {
      onStrokeComplete?.({ id: newId(), color, width: PEN_WIDTH, points: pointsRef.current });
    } else if (mode === 'eraser' && erasedRef.current.size > 0) {
      onErase?.(erasedRef.current);
    }
    pointsRef.current = [];
    erasedRef.current = new Set();
    setLivePoints(null);
    setErased(EMPTY_SET);
    if (engine === 'spen') {
      // The committed stroke now renders from the document; drop the native canvas's live copy.
      setClearToken((token) => token + 1);
    }
  }, [color, engine, onStrokeComplete, onErase]);

  // --- S Pen input (native canvas, coordinates in physical pixels) ---
  const handleSpenDraw = useCallback(
    (point: SpenCanvasPoint) => {
      const ratio = PixelRatio.get();
      const x = point.x / ratio;
      const y = point.y / ratio;
      switch (point.action) {
        case 'down':
          begin(x, y, point.pressure, point.toolType === 'eraser');
          break;
        case 'move':
          move(x, y, point.pressure);
          break;
        default:
          move(x, y, point.pressure);
          end();
      }
    },
    [begin, move, end]
  );

  // --- Touch input (finger or Apple Pencil) ---
  const pressureOf = (event: GestureResponderEvent) =>
    (event.nativeEvent as { force?: number }).force ?? 0.5;

  const handleGrant = useCallback(
    (event: GestureResponderEvent) => {
      const { pageX, pageY, locationX, locationY } = event.nativeEvent;
      offsetRef.current = { x: pageX - locationX, y: pageY - locationY };
      begin(locationX, locationY, pressureOf(event), false);
    },
    [begin]
  );

  const handleMove = useCallback(
    (event: GestureResponderEvent) => {
      const { pageX, pageY } = event.nativeEvent;
      move(pageX - offsetRef.current.x, pageY - offsetRef.current.y, pressureOf(event));
    },
    [move]
  );

  const penWidthPx = PEN_WIDTH * scale;
  const interactive = tool !== null;
  const liveStroke = useMemo<Stroke[]>(
    () => (livePoints ? [{ id: 'live', color, width: PEN_WIDTH, points: livePoints }] : []),
    [livePoints, color]
  );

  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        { width, height, pointerEvents: interactive ? 'box-none' : 'none' },
      ]}>
      {!imageFailed && shown && visible.length > 0 ? (
        <Image
          source={{ uri: shown.uri }}
          cachePolicy="memory"
          contentFit="fill"
          transition={null}
          style={[StyleSheet.absoluteFill, styles.noTouch]}
        />
      ) : null}
      {!imageFailed && pending && pending.uri !== shown?.uri ? (
        // Loads the next version off screen; the visible image swaps to it once it is ready.
        <Image
          key={pending.uri}
          source={{ uri: pending.uri }}
          cachePolicy="memory"
          contentFit="fill"
          onLoad={() => setShown(pending)}
          onError={() => setImageFailed(true)}
          style={[StyleSheet.absoluteFill, styles.loader]}
        />
      ) : null}

      <View style={[StyleSheet.absoluteFill, styles.noTouch]}>
        <SegmentInk strokes={unrendered} scale={scale} />
        <SegmentInk strokes={liveStroke} scale={scale} />
      </View>

      {interactive && engine === 'spen' ? (
        <SpenCanvasView
          style={[StyleSheet.absoluteFill, styles.transparent]}
          inkColor={tool === 'eraser' ? TRANSPARENT : color}
          minStrokeWidth={penWidthPx * PixelRatio.get()}
          maxStrokeWidth={penWidthPx * PixelRatio.get()}
          clearToken={clearToken}
          onDraw={handleSpenDraw}
        />
      ) : null}

      {interactive && engine !== 'spen' ? (
        <View
          style={StyleSheet.absoluteFill}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderTerminationRequest={() => false}
          onResponderGrant={handleGrant}
          onResponderMove={handleMove}
          onResponderRelease={end}
          onResponderTerminate={end}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
  },
  transparent: {
    backgroundColor: 'transparent',
  },
  noTouch: {
    pointerEvents: 'none',
  },
  loader: {
    opacity: 0,
    pointerEvents: 'none',
  },
});
