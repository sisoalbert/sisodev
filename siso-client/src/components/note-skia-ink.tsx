import {
  Canvas,
  DashPathEffect,
  Group,
  Path,
  RoundedRect,
  Skia,
  type SkPath,
} from '@shopify/react-native-skia';
import { memo, useMemo } from 'react';
import { StyleSheet } from 'react-native';

import type { Stroke, StrokePoint } from '@/lib/canvas-note';
import type { Box } from '@/lib/ink-geometry';
import {
  isEvenLine,
  liveOutlinePath,
  PEN_OPACITY,
  renderOrder,
  safeColor,
  strokeCenterPath,
  strokeOutlinePath,
} from '@/lib/ink-render';

const SELECTION_COLOR = '#2563EB';

const skPaths = new WeakMap<Stroke, SkPath | null>();

/** The stroke as a Skia path in page units. Saved strokes are never mutated, so it is cached. */
function skiaPath(stroke: Stroke, live: boolean): SkPath | null {
  if (!live && skPaths.has(stroke)) {
    return skPaths.get(stroke) ?? null;
  }
  const svg = isEvenLine(stroke)
    ? strokeCenterPath(stroke.points)
    : live
      ? liveOutlinePath(stroke)
      : strokeOutlinePath(stroke);
  const path = svg === '' ? null : Skia.Path.MakeFromSVGString(svg);
  if (!live) {
    skPaths.set(stroke, path);
  }
  return path;
}

/** One stroke: a filled `perfect-freehand` outline, or an even line for snapped shapes. */
const InkStroke = memo(function InkStroke({ stroke, live = false }: { stroke: Stroke; live?: boolean }) {
  const path = useMemo(() => skiaPath(stroke, live), [stroke, live]);
  if (!path) {
    return null;
  }
  const opacity = PEN_OPACITY[stroke.tool];
  const color = safeColor(stroke.color);
  return isEvenLine(stroke) ? (
    <Path
      path={path}
      color={color}
      opacity={opacity}
      style="stroke"
      strokeWidth={Math.max(0.5, Math.min(100, stroke.width))}
      strokeCap="round"
      strokeJoin="round"
    />
  ) : (
    <Path path={path} color={color} opacity={opacity} />
  );
});

const InkLayer = memo(function InkLayer({ strokes, live = false }: { strokes: readonly Stroke[]; live?: boolean }) {
  return renderOrder(strokes).map((stroke) => <InkStroke key={stroke.id} stroke={stroke} live={live} />);
});

type Props = {
  width: number;
  height: number;
  /** Page units to pixels. */
  scale: number;
  /** Saved strokes, without the lasso selection. */
  strokes: readonly Stroke[];
  /** The pen stroke being drawn. */
  live: Stroke | null;
  selected: readonly Stroke[];
  selectionBox: Box | null;
  /** How far the selection is being dragged, in page units. */
  offset: { dx: number; dy: number } | null;
  /** The lasso loop being drawn, in page units. */
  lasso: readonly StrokePoint[] | null;
};

/**
 * A page's ink drawn by Skia on the GPU: saved strokes, the stroke being drawn, the lasso
 * selection (its own group, so dragging it only moves that group) and the lasso loop. It uses
 * the same outlines as the SVG image and the web canvas, so ink looks the same everywhere, but
 * a new point costs one path rebuild instead of re-encoding and reloading an SVG image.
 */
export function NoteSkiaInk({ width, height, scale, strokes, live, selected, selectionBox, offset, lasso }: Props) {
  const liveStrokes = useMemo(() => (live ? [live] : []), [live]);
  const lassoPath = useMemo(() => {
    if (!lasso || lasso.length < 2) {
      return null;
    }
    const builder = Skia.PathBuilder.Make();
    builder.moveTo(lasso[0][0], lasso[0][1]);
    for (let i = 1; i < lasso.length; i += 1) {
      builder.lineTo(lasso[i][0], lasso[i][1]);
    }
    return builder.build();
  }, [lasso]);
  const px = scale > 0 ? 1 / scale : 1; // one pixel, in page units

  return (
    <Canvas style={[StyleSheet.absoluteFill, { width, height, pointerEvents: 'none' }]}>
      <Group transform={[{ scale }]}>
        <InkLayer strokes={strokes} />
        <InkLayer strokes={liveStrokes} live />

        {selectionBox ? (
          <Group transform={[{ translateX: offset?.dx ?? 0 }, { translateY: offset?.dy ?? 0 }]}>
            <InkLayer strokes={selected} />
            <RoundedRect
              x={selectionBox.minX - 8}
              y={selectionBox.minY - 8}
              width={selectionBox.maxX - selectionBox.minX + 16}
              height={selectionBox.maxY - selectionBox.minY + 16}
              r={4 * px}
              color={SELECTION_COLOR}
              style="stroke"
              strokeWidth={1.5 * px}>
              <DashPathEffect intervals={[6 * px, 4 * px]} />
            </RoundedRect>
          </Group>
        ) : null}

        {lassoPath ? (
          <Path path={lassoPath} color={SELECTION_COLOR} style="stroke" strokeWidth={2 * px} strokeCap="round">
            <DashPathEffect intervals={[1 * px, 6 * px]} />
          </Path>
        ) : null}
      </Group>
    </Canvas>
  );
}
