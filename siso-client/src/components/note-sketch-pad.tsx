import { Image } from 'expo-image';
import { memo, type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { type GestureResponderEvent, PixelRatio, StyleSheet, View } from 'react-native';

import { NoteSkiaInk } from '@/components/note-skia-ink';
import type { NoteSketchPadProps } from '@/components/note-sketch-pad.types';
import { SpenCanvasView } from '@/components/spen-canvas';
import { useInkInput } from '@/hooks/use-ink-input';
import { PAGE_WIDTH, type Stroke, type StrokePoint } from '@/lib/canvas-note';
import { PEN_OPACITY, radiusAt, renderOrder, strokesSvgUri } from '@/lib/ink-render';
import type { SpenCanvasPoint } from '@/lib/spen-types';

export type { Brush, EraserSettings, NoteSketchPadProps, SketchTool } from '@/components/note-sketch-pad.types';

const TRANSPARENT = '#00000000';
const SELECTION_COLOR = '#2563EB';

/**
 * Draws strokes as plain views, one rotated rounded bar per segment, as wide as the pen is at
 * that point. Used for the stroke being drawn and for strokes the page image does not show yet;
 * it needs no native drawing module. Translucent pens are drawn opaque inside a translucent
 * group, so overlapping bars do not darken.
 */
const SegmentInk = memo(function SegmentInk({
  strokes,
  scale,
}: {
  strokes: readonly Stroke[];
  scale: number;
}) {
  const groups: ReactNode[] = [];
  for (const stroke of renderOrder(strokes)) {
    const bars: ReactNode[] = [];
    const { points } = stroke;
    const widthAt = (p: number) =>
      Math.max(0.75, (stroke.shape ? stroke.width / 2 : radiusAt(stroke, p)) * 2 * scale);
    if (points.length === 1) {
      const w = widthAt(points[0][2]);
      bars.push(
        <View
          key="dot"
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
    }
    for (let i = 1; i < points.length; i += 1) {
      const w = widthAt((points[i - 1][2] + points[i][2]) / 2);
      const x1 = points[i - 1][0] * scale;
      const y1 = points[i - 1][1] * scale;
      const x2 = points[i][0] * scale;
      const y2 = points[i][1] * scale;
      const length = Math.hypot(x2 - x1, y2 - y1) + w; // + w: round ends overlap at the joints
      bars.push(
        <View
          key={i}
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
    const opacity = PEN_OPACITY[stroke.tool];
    groups.push(
      <View
        key={stroke.id}
        needsOffscreenAlphaCompositing={opacity < 1}
        style={[StyleSheet.absoluteFill, { opacity }]}>
        {bars}
      </View>
    );
  }
  return groups;
});

/** The lasso loop being drawn: small dots along it. */
const LassoTrail = memo(function LassoTrail({ points, scale }: { points: readonly StrokePoint[]; scale: number }) {
  const dots: ReactNode[] = [];
  let travelled = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    if (i > 0) {
      travelled += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]) * scale;
    }
    if (travelled >= 6) {
      travelled = 0;
      dots.push(
        <View
          key={i}
          style={[styles.lassoDot, { left: points[i][0] * scale - 1.5, top: points[i][1] * scale - 1.5 }]}
        />
      );
    }
  }
  return dots;
});

/**
 * One page's ink on iOS and Android, built only from modules already in the app binary so it
 * ships over the air:
 * - Saved strokes render as one SVG image per page through `expo-image` (pressure outlines from
 *   `ink-render.ts`). A hidden second image loads each new version and the visible one switches
 *   only once it is ready, so the ink never blinks. Strokes the visible image does not contain
 *   yet (or every stroke, if the image fails to load) are drawn with `SegmentInk`.
 * - A lasso selection is drawn as its own image, so dragging it only moves that image.
 * - Input comes from the native S Pen canvas (`engine === 'spen'`: stylus only, fingers scroll;
 *   the canvas itself is invisible and only reports points) or the touch responder (`engine === 'touch'`: a finger or Apple Pencil draws), through the
 *   shared `useInkInput` controller.
 * The web build uses `note-sketch-pad.web.tsx` (an HTML canvas) instead.
 */
export function NoteSketchPad({
  strokes,
  width,
  height,
  tool,
  brush,
  eraser,
  autoShape,
  engine,
  skia = false,
  selection,
  onInkEdit,
  onSelect,
  onActivate,
  onPanScroll,
}: NoteSketchPadProps) {
  const scale = width / PAGE_WIDTH;
  const [clearToken, setClearToken] = useState(0);
  const [shown, setShown] = useState<{ uri: string; ids: ReadonlySet<string> } | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const offsetRef = useRef({ x: 0, y: 0 });
  /** Set while two fingers scroll the list instead of drawing. */
  const panRef = useRef<{ startY: number } | null>(null);

  const { begin, move, end, cancel, preview, visible, selectedStrokes, selectionBox } = useInkInput({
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

  const handleEnd = useCallback(() => {
    end();
    if (engine === 'spen') {
      // The native canvas keeps every point it saw until cleared; it is invisible, so just
      // drop them to keep its memory small.
      setClearToken((token) => token + 1);
    }
  }, [end, engine]);

  /** Everything except the selection, which has its own layer. */
  const base = useMemo(
    () => (selection && selection.size > 0 ? visible.filter((stroke) => !selection.has(stroke.id)) : visible),
    [visible, selection]
  );
  const heightUnits = scale > 0 ? Math.ceil(height / scale) : 0;
  const pending = useMemo(
    () =>
      skia || base.length === 0 || heightUnits === 0
        ? null
        : { uri: strokesSvgUri(base, heightUnits), ids: new Set(base.map((s) => s.id)) },
    [base, heightUnits, skia]
  );
  const unrendered = useMemo(
    () => (imageFailed ? base : base.filter((stroke) => !shown?.ids.has(stroke.id))),
    [base, shown, imageFailed]
  );
  const selectionUri = useMemo(
    () =>
      !skia && selectedStrokes.length > 0 && heightUnits > 0 ? strokesSvgUri(selectedStrokes, heightUnits) : null,
    [selectedStrokes, heightUnits, skia]
  );
  const liveStrokes = useMemo(() => (preview.live ? [preview.live] : []), [preview.live]);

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
          handleEnd();
      }
    },
    [begin, move, handleEnd]
  );

  // --- Touch input (finger or Apple Pencil) ---
  const pressureOf = (event: GestureResponderEvent) =>
    (event.nativeEvent as { force?: number }).force ?? 0.5;

  const averageY = (event: GestureResponderEvent) => {
    const { touches } = event.nativeEvent;
    return touches.reduce((sum, touch) => sum + touch.pageY, 0) / Math.max(1, touches.length);
  };

  /** Two fingers on the page scroll the list (when it cannot scroll by itself). */
  const startPan = useCallback(
    (event: GestureResponderEvent) => {
      panRef.current = { startY: averageY(event) };
      onPanScroll?.('start', 0);
    },
    [onPanScroll]
  );

  const handleGrant = useCallback(
    (event: GestureResponderEvent) => {
      const { pageX, pageY, locationX, locationY, touches } = event.nativeEvent;
      offsetRef.current = { x: pageX - locationX, y: pageY - locationY };
      if (onPanScroll && touches.length >= 2) {
        onActivate?.();
        startPan(event);
        return;
      }
      begin(locationX, locationY, pressureOf(event));
    },
    [begin, onActivate, onPanScroll, startPan]
  );

  const handleMove = useCallback(
    (event: GestureResponderEvent) => {
      if (onPanScroll && event.nativeEvent.touches.length >= 2) {
        if (!panRef.current) {
          cancel(); // The first finger's stroke was the start of a scroll, not ink.
          startPan(event);
        }
        onPanScroll('move', averageY(event) - (panRef.current?.startY ?? 0));
        return;
      }
      if (panRef.current) {
        return; // One finger left after a scroll: wait for it to lift.
      }
      const { pageX, pageY } = event.nativeEvent;
      move(pageX - offsetRef.current.x, pageY - offsetRef.current.y, pressureOf(event));
    },
    [move, cancel, onPanScroll, startPan]
  );

  const handleTouchEnd = useCallback(() => {
    if (panRef.current) {
      panRef.current = null;
      onPanScroll?.('end', 0);
      return;
    }
    handleEnd();
  }, [handleEnd, onPanScroll]);

  const interactive = tool !== null;
  const offset = preview.offset ?? { dx: 0, dy: 0 };

  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        { width, height, pointerEvents: interactive ? 'box-none' : 'none' },
      ]}>
      {skia ? (
        <NoteSkiaInk
          // Changing tool changes the page layout (format bar, keyboard) and the pad's touch
          // handling; a Skia surface that is laid out again without its scene changing stays
          // blank until the next stroke, so start a fresh canvas with each tool.
          key={tool ?? 'idle'}
          width={width}
          height={height}
          scale={scale}
          strokes={base}
          live={preview.live}
          selected={selectedStrokes}
          selectionBox={selectionBox}
          offset={preview.offset}
          lasso={preview.lasso}
        />
      ) : (
        <>
      {!imageFailed && shown && base.length > 0 ? (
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
        <SegmentInk strokes={liveStrokes} scale={scale} />
      </View>

      {selectionBox ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.noTouch,
            { transform: [{ translateX: offset.dx * scale }, { translateY: offset.dy * scale }] },
          ]}>
          {selectionUri && !imageFailed ? (
            <Image
              source={{ uri: selectionUri }}
              cachePolicy="memory"
              contentFit="fill"
              transition={null}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <SegmentInk strokes={selectedStrokes} scale={scale} />
          )}
          <View
            style={[
              styles.selectionBox,
              {
                left: (selectionBox.minX - 8) * scale,
                top: (selectionBox.minY - 8) * scale,
                width: (selectionBox.maxX - selectionBox.minX + 16) * scale,
                height: (selectionBox.maxY - selectionBox.minY + 16) * scale,
              },
            ]}
          />
        </View>
      ) : null}

      {preview.lasso ? (
        <View style={[StyleSheet.absoluteFill, styles.noTouch]}>
          <LassoTrail points={preview.lasso} scale={scale} />
        </View>
      ) : null}
        </>
      )}

      {interactive && engine === 'spen' ? (
        // Input only. The native canvas paints an opaque background of its own
        // (`react-native-s-pen` SpenCanvasView, #E9EDDF) that a `backgroundColor` style cannot
        // remove on Android: React Native keeps a view's own background under any colour it
        // sets, and ignores `transparent`. Fully transparent, it still receives the pen (Android
        // delivers touches regardless of alpha), and the live line is drawn here like on iOS.
        <SpenCanvasView
          style={[StyleSheet.absoluteFill, styles.inputOnly]}
          inkColor={TRANSPARENT}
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
          onResponderRelease={handleTouchEnd}
          onResponderTerminate={handleTouchEnd}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
  },
  inputOnly: {
    opacity: 0,
  },
  noTouch: {
    pointerEvents: 'none',
  },
  loader: {
    opacity: 0,
    pointerEvents: 'none',
  },
  selectionBox: {
    position: 'absolute',
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: SELECTION_COLOR,
    borderRadius: 4,
  },
  lassoDot: {
    position: 'absolute',
    width: 3,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: SELECTION_COLOR,
  },
});
