/**
 * Smart ink without native code (ships over the air):
 * - `recognizeShape` turns a hand-drawn line, rectangle, triangle or ellipse into a clean one
 *   ("Auto-fix shapes" in the pen settings).
 * - `straightenStrokes` levels handwriting that runs uphill or downhill, line by line.
 * Geometry only: no model, so it is predictable and works offline on every platform.
 */

import type { ShapeKind, Stroke, StrokePoint } from '@/lib/canvas-note';
import { type Box, rotateStroke, strokeBox } from '@/lib/ink-geometry';

type Vec = [number, number];

/** Angles within this of horizontal or vertical (or 45°) snap to it. */
const SNAP_ANGLE = (8 * Math.PI) / 180;
const ELLIPSE_SAMPLES = 72;
/** Smaller drawings are left alone, so handwriting ("o", "l", "D") is never turned into shapes. */
const MIN_SHAPE_SIZE = 110;

function dist(a: Vec, b: Vec): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function pathLength(points: readonly Vec[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += dist(points[i - 1], points[i]);
  }
  return length;
}

function perpendicularDistance(p: Vec, a: Vec, b: Vec): number {
  const length = dist(a, b);
  if (length === 0) {
    return dist(p, a);
  }
  return Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / length;
}

/** Ramer–Douglas–Peucker: the corners of a polyline, within `epsilon`. */
function simplify(points: readonly Vec[], epsilon: number): Vec[] {
  if (points.length < 3) {
    return [...points];
  }
  let index = 0;
  let max = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i += 1) {
    const d = perpendicularDistance(points[i], first, last);
    if (d > max) {
      max = d;
      index = i;
    }
  }
  if (max <= epsilon) {
    return [first, last];
  }
  const left = simplify(points.slice(0, index + 1), epsilon);
  const right = simplify(points.slice(index), epsilon);
  return [...left.slice(0, -1), ...right];
}

/**
 * Corners of a closed loop. RDP needs two fixed ends, so the loop is split at the point
 * farthest from its start, which is always a corner-like extreme.
 */
function loopCorners(points: readonly Vec[], epsilon: number): Vec[] {
  let far = 0;
  let best = 0;
  for (let i = 1; i < points.length; i += 1) {
    const d = dist(points[0], points[i]);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const a = simplify(points.slice(0, far + 1), epsilon);
  const b = simplify([...points.slice(far), points[0]], epsilon);
  const corners = [...a.slice(0, -1), ...b.slice(0, -1)];
  // Merge corners that ended up next to each other (a wobble at a corner).
  const merged: Vec[] = [];
  for (const corner of corners) {
    if (merged.length === 0 || dist(merged[merged.length - 1], corner) > epsilon * 1.5) {
      merged.push(corner);
    }
  }
  if (merged.length > 2 && dist(merged[0], merged[merged.length - 1]) <= epsilon * 1.5) {
    merged.pop();
  }
  // Drop corners where the outline barely turns (on a straight edge).
  return merged.filter((corner, i) => {
    const prev = merged[(i - 1 + merged.length) % merged.length];
    const next = merged[(i + 1) % merged.length];
    const a1 = Math.atan2(corner[1] - prev[1], corner[0] - prev[0]);
    const a2 = Math.atan2(next[1] - corner[1], next[0] - corner[0]);
    let turn = Math.abs(a2 - a1);
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    return turn > (25 * Math.PI) / 180;
  });
}

function polygonArea(points: readonly Vec[]): number {
  let area = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    area += (points[j][0] + points[i][0]) * (points[j][1] - points[i][1]);
  }
  return Math.abs(area / 2);
}

/** Principal axis angle of a point cloud (radians). */
function principalAngle(points: readonly Vec[]): number {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of points) {
    cx += x;
    cy += y;
  }
  cx /= points.length;
  cy /= points.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of points) {
    sxx += (x - cx) ** 2;
    syy += (y - cy) ** 2;
    sxy += (x - cx) * (y - cy);
  }
  return 0.5 * Math.atan2(2 * sxy, sxx - syy);
}

/** Snaps an angle (radians) to the nearest multiple of `step` when it is within `SNAP_ANGLE`. */
function snapAngle(angle: number, step: number): number {
  const snapped = Math.round(angle / step) * step;
  return Math.abs(angle - snapped) <= SNAP_ANGLE ? snapped : angle;
}

function rotate([x, y]: Vec, angle: number, cx: number, cy: number): Vec {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
}

/** A box around the points in a frame rotated by `angle`, as 4 corners in page space. */
function rotatedBox(points: readonly Vec[], angle: number): { corners: Vec[]; w: number; h: number; c: Vec } {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of points) {
    cx += x;
    cy += y;
  }
  cx /= points.length;
  cy /= points.length;
  const local = points.map((p) => rotate(p, -angle, cx, cy));
  const xs = local.map((p) => p[0]);
  const ys = local.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const corners: Vec[] = [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ].map((p) => rotate(p as Vec, angle, cx, cy));
  const center = rotate([(minX + maxX) / 2, (minY + maxY) / 2], angle, cx, cy);
  return { corners, w: maxX - minX, h: maxY - minY, c: center };
}

/** Points along a closed polygon, enough that the even-width renderer keeps sharp corners. */
function polygonPoints(corners: readonly Vec[]): Vec[] {
  return [...corners, corners[0]];
}

function toStroke(points: readonly Vec[], pressure: number): StrokePoint[] {
  return points.map(([x, y]) => [Math.round(x), Math.round(y), pressure]);
}

export type RecognizedShape = { kind: ShapeKind; points: StrokePoint[] };

/**
 * Recognizes a single stroke as a line, triangle, rectangle or ellipse and returns the clean
 * shape's points, or `null` when it does not look like one (it then stays as drawn).
 */
export function recognizeShape(raw: readonly StrokePoint[]): RecognizedShape | null {
  if (raw.length < 6) {
    return null;
  }
  const points: Vec[] = raw.map(([x, y]) => [x, y]);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  if (diag < MIN_SHAPE_SIZE) {
    return null; // Too small to mean a shape: letters, dots, ticks.
  }
  const length = pathLength(points);
  const first = points[0];
  const last = points[points.length - 1];
  const gap = dist(first, last);
  const pressure = 0.5;

  // A line: every point close to the segment between the ends.
  if (gap > length * 0.8) {
    const deviation = Math.max(...points.map((p) => perpendicularDistance(p, first, last)));
    if (deviation <= Math.max(6, gap * 0.06)) {
      const angle = snapAngle(Math.atan2(last[1] - first[1], last[0] - first[0]), Math.PI / 4);
      const end: Vec = [first[0] + Math.cos(angle) * gap, first[1] + Math.sin(angle) * gap];
      return { kind: 'line', points: toStroke([first, end], pressure) };
    }
    return null;
  }

  // Closed shapes end near where they started.
  if (gap > Math.max(30, diag * 0.22)) {
    return null;
  }
  const loop = gap > 0 ? [...points, first] : points;
  const corners = loopCorners(loop, diag * 0.06);
  const circularity = (4 * Math.PI * polygonArea(loop)) / length ** 2;

  if (corners.length === 3) {
    return { kind: 'triangle', points: toStroke(polygonPoints(corners), pressure) };
  }
  if (corners.length === 4 && circularity < 0.9) {
    const edgeAngle = Math.atan2(corners[1][1] - corners[0][1], corners[1][0] - corners[0][0]);
    // Average the four edge directions, folded into a quarter turn, then snap to the axes.
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) * 4;
      sx += Math.cos(angle);
      sy += Math.sin(angle);
    }
    const folded = Number.isFinite(Math.atan2(sy, sx)) ? Math.atan2(sy, sx) / 4 : edgeAngle;
    const angle = snapAngle(folded, Math.PI / 2);
    const { corners: box } = rotatedBox(points, angle);
    return { kind: 'rectangle', points: toStroke(polygonPoints(box), pressure) };
  }
  if (circularity > 0.78 && corners.length !== 3) {
    const angle = snapAngle(principalAngle(points), Math.PI / 2);
    const { w, h, c } = rotatedBox(points, angle);
    let rx = w / 2;
    let ry = h / 2;
    if (Math.abs(rx - ry) <= Math.max(rx, ry) * 0.12) {
      rx = ry = (rx + ry) / 2; // Close enough to a circle: make it one.
    }
    const ellipse: Vec[] = [];
    for (let i = 0; i <= ELLIPSE_SAMPLES; i += 1) {
      const t = (i / ELLIPSE_SAMPLES) * Math.PI * 2;
      ellipse.push(rotate([c[0] + Math.cos(t) * rx, c[1] + Math.sin(t) * ry], angle, c[0], c[1]));
    }
    return { kind: 'ellipse', points: toStroke(ellipse, pressure) };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Straighten handwriting

/** Groups strokes into lines of writing by how much their vertical extents overlap. */
function groupIntoLines(strokes: readonly Stroke[]): Stroke[][] {
  const items = strokes
    .map((stroke) => ({ stroke, box: strokeBox(stroke) }))
    .sort((a, b) => (a.box.minY + a.box.maxY) / 2 - (b.box.minY + b.box.maxY) / 2);
  const lines: { box: Box; strokes: Stroke[] }[] = [];
  for (const item of items) {
    const line = lines.find((candidate) => {
      const overlap = Math.min(candidate.box.maxY, item.box.maxY) - Math.max(candidate.box.minY, item.box.minY);
      const smaller = Math.min(candidate.box.maxY - candidate.box.minY, item.box.maxY - item.box.minY);
      return overlap > smaller * 0.4;
    });
    if (line) {
      line.strokes.push(item.stroke);
      line.box = {
        minX: Math.min(line.box.minX, item.box.minX),
        minY: Math.min(line.box.minY, item.box.minY),
        maxX: Math.max(line.box.maxX, item.box.maxX),
        maxY: Math.max(line.box.maxY, item.box.maxY),
      };
    } else {
      lines.push({ box: item.box, strokes: [item.stroke] });
    }
  }
  return lines.map((line) => line.strokes);
}

/** Least-squares slope angle of a line of writing (radians), from the bottom of each stroke. */
function lineAngle(strokes: readonly Stroke[]): { angle: number; cx: number; cy: number } | null {
  // Stroke bottoms trace the baseline better than every point (ascenders, descenders).
  const samples: Vec[] = strokes.map((stroke) => {
    const box = strokeBox(stroke);
    return [(box.minX + box.maxX) / 2, box.maxY];
  });
  const all = strokes.flatMap((stroke) => stroke.points.map(([x, y]) => [x, y] as Vec));
  const source = samples.length >= 3 ? samples : all;
  const n = source.length;
  const mx = source.reduce((sum, p) => sum + p[0], 0) / n;
  const my = source.reduce((sum, p) => sum + p[1], 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const [x, y] of source) {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (y - my);
  }
  if (sxx < 1) {
    return null;
  }
  const cx = all.reduce((sum, p) => sum + p[0], 0) / all.length;
  const cy = all.reduce((sum, p) => sum + p[1], 0) / all.length;
  return { angle: Math.atan(sxy / sxx), cx, cy };
}

/**
 * Levels each line of handwriting in `strokes`: lines tilted up to 30° are rotated about their
 * centre so they run horizontally. Returns replacements by stroke id (same ids, so one undo
 * step puts them back).
 */
export function straightenStrokes(strokes: readonly Stroke[]): Map<string, Stroke> {
  const replaced = new Map<string, Stroke>();
  for (const line of groupIntoLines(strokes)) {
    const fit = lineAngle(line);
    if (!fit || Math.abs(fit.angle) < (1 * Math.PI) / 180 || Math.abs(fit.angle) > Math.PI / 6) {
      continue;
    }
    for (const stroke of line) {
      replaced.set(stroke.id, rotateStroke(stroke, -fit.angle, fit.cx, fit.cy));
    }
  }
  return replaced;
}
