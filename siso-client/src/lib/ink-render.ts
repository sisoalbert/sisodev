/**
 * How strokes look. Every pen stroke is turned into a filled outline by `perfect-freehand`, so
 * pressure (S Pen, Apple Pencil, web pens) widens and thins the line, and the same outline is
 * drawn by the native SVG image (`strokesSvgUri`) and the web canvas (`Path2D` from
 * `strokeOutlinePath`). Outlines are cached per stroke object (strokes are never mutated).
 */

import { getStroke, type StrokeOptions } from 'perfect-freehand';

import {
  PAGE_WIDTH,
  type PenType,
  type Stroke,
  type StrokePoint,
} from '@/lib/canvas-note';

/** Opacity each pen is drawn with. */
export const PEN_OPACITY: Record<PenType, number> = {
  pen: 1,
  fountain: 1,
  pencil: 0.82,
  highlighter: 0.38,
};

function hasRealPressure(points: readonly StrokePoint[]): boolean {
  const first = points[0]?.[2];
  return points.some((point) => Math.abs(point[2] - first) > 0.02);
}

/** `perfect-freehand` settings for a stroke. `size` is the line's diameter in page units. */
export function strokeOptions(stroke: Pick<Stroke, 'tool' | 'width' | 'points' | 'shape'>, last = true): StrokeOptions {
  const size = stroke.width;
  if (stroke.shape) {
    return { size, thinning: 0, smoothing: 0.1, streamline: 0, simulatePressure: false, last };
  }
  // Fingers and mice report a constant pressure: let the fountain pen use the drawing speed.
  const simulatePressure = !hasRealPressure(stroke.points);
  switch (stroke.tool) {
    case 'fountain':
      return {
        size,
        thinning: 0.65,
        smoothing: 0.6,
        streamline: 0.45,
        simulatePressure,
        start: { taper: size * 2, cap: true },
        end: { taper: size * 4, cap: true },
        last,
      };
    case 'pencil':
      return { size, thinning: 0.35, smoothing: 0.4, streamline: 0.3, simulatePressure, last };
    case 'highlighter':
      return { size, thinning: 0, smoothing: 0.6, streamline: 0.5, simulatePressure: false, last };
    case 'pen':
    default:
      return {
        size,
        thinning: simulatePressure ? 0.15 : 0.3,
        smoothing: 0.5,
        streamline: 0.4,
        simulatePressure,
        last,
      };
  }
}

/** Line radius at a point, matching `perfect-freehand` closely enough for live previews. */
export function radiusAt(stroke: Pick<Stroke, 'tool' | 'width' | 'points' | 'shape'>, pressure: number): number {
  const { thinning = 0, size = stroke.width } = strokeOptions(stroke);
  return Math.max(0.4, (size * (0.5 - thinning * (0.5 - pressure))));
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** SVG path data of a closed outline polygon, smoothed with quadratic curves. */
function outlineToPath(outline: readonly number[][]): string {
  if (outline.length < 2) {
    return '';
  }
  let d = `M${round1(outline[0][0])} ${round1(outline[0][1])}Q`;
  for (let i = 0; i < outline.length; i += 1) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % outline.length];
    d += `${round1(x0)} ${round1(y0)} ${round1((x0 + x1) / 2)} ${round1((y0 + y1) / 2)} `;
  }
  return `${d}Z`;
}

/**
 * Snapped shapes are drawn as an even line along their points (sharp corners); everything else
 * as a filled pressure outline.
 */
export function isEvenLine(stroke: Pick<Stroke, 'shape'>): boolean {
  return stroke.shape !== undefined;
}

/** SVG path data straight through the points (for `isEvenLine` strokes), in page units. */
export function strokeCenterPath(points: readonly StrokePoint[]): string {
  if (points.length === 0) {
    return '';
  }
  let d = `M${round1(points[0][0])} ${round1(points[0][1])}`;
  for (let i = 1; i < points.length; i += 1) {
    d += `L${round1(points[i][0])} ${round1(points[i][1])}`;
  }
  return points.length === 1 ? `${d}l0.1 0` : d;
}

const pathCache = new WeakMap<Stroke, string>();

/** The stroke's filled outline as SVG path data, in page units. */
export function strokeOutlinePath(stroke: Stroke): string {
  const cached = pathCache.get(stroke);
  if (cached !== undefined) {
    return cached;
  }
  const outline = getStroke(stroke.points as number[][], strokeOptions(stroke));
  const d = outlineToPath(outline);
  pathCache.set(stroke, d);
  return d;
}

/** Outline path for a stroke still being drawn (not cached; its points keep changing). */
export function liveOutlinePath(stroke: Stroke): string {
  return outlineToPath(getStroke(stroke.points as number[][], strokeOptions(stroke, false)));
}

/** Highlighters first, so they sit under the pen ink, as on paper. */
export function renderOrder(strokes: readonly Stroke[]): readonly Stroke[] {
  if (!strokes.some((stroke) => stroke.tool === 'highlighter')) {
    return strokes;
  }
  return [
    ...strokes.filter((stroke) => stroke.tool === 'highlighter'),
    ...strokes.filter((stroke) => stroke.tool !== 'highlighter'),
  ];
}

// ---------------------------------------------------------------------------------------------
// SVG image of a page's ink (native renders it with expo-image; no SVG native module needed).

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 of an ASCII string (SVG markup built here is always ASCII). */
export function base64Ascii(text: string): string {
  const native = (globalThis as { btoa?: (data: string) => string }).btoa;
  if (native) {
    return native(text);
  }
  let out = '';
  for (let i = 0; i < text.length; i += 3) {
    const a = text.charCodeAt(i);
    const b = i + 1 < text.length ? text.charCodeAt(i + 1) : NaN;
    const c = i + 2 < text.length ? text.charCodeAt(i + 2) : NaN;
    const n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63];
    out += Number.isNaN(b) ? '=' : BASE64[(n >> 6) & 63];
    out += Number.isNaN(c) ? '=' : BASE64[n & 63];
  }
  return out;
}

const SAFE_COLOR = /^#[0-9a-fA-F]{6}$/;

export function safeColor(color: string): string {
  return SAFE_COLOR.test(color) ? color : '#111111';
}

/**
 * A `data:` URI of an SVG with the given strokes, in page units (`viewBox` 1000 wide), so the
 * URI only changes when the ink changes, never with the screen size. Base64 because Android's
 * image loader only reads base64 data URIs.
 */
export function strokesSvgUri(strokes: readonly Stroke[], heightUnits: number): string {
  const height = Math.max(1, Math.ceil(heightUnits));
  let paths = '';
  for (const stroke of renderOrder(strokes)) {
    const opacity = PEN_OPACITY[stroke.tool];
    const color = safeColor(stroke.color);
    if (isEvenLine(stroke)) {
      const width = Math.max(0.5, Math.min(100, stroke.width));
      paths +=
        `<path d="${strokeCenterPath(stroke.points)}" fill="none" stroke="${color}" stroke-width="${width}" ` +
        `stroke-linecap="round" stroke-linejoin="round"${opacity < 1 ? ` stroke-opacity="${opacity}"` : ''}/>`;
    } else {
      paths +=
        `<path d="${strokeOutlinePath(stroke)}" fill="${color}"` +
        `${opacity < 1 ? ` fill-opacity="${opacity}"` : ''}/>`;
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_WIDTH}" height="${height}" ` +
    `viewBox="0 0 ${PAGE_WIDTH} ${height}" preserveAspectRatio="none">${paths}</svg>`;
  return `data:image/svg+xml;base64,${base64Ascii(svg)}`;
}
