/**
 * Geometry on strokes in page units: hit testing for the erasers, lasso selection, cutting
 * strokes with the area eraser, and moving strokes. Pure functions, shared by every surface.
 */

import { ERASER_RADIUS, newId, type Stroke, type StrokePoint } from '@/lib/canvas-note';

export type Box = { minX: number; minY: number; maxX: number; maxY: number };

export function strokeBox(stroke: Stroke): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of stroke.points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const pad = stroke.width / 2;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

export function strokesBox(strokes: readonly Stroke[]): Box | null {
  if (strokes.length === 0) {
    return null;
  }
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const stroke of strokes) {
    const b = strokeBox(stroke);
    box.minX = Math.min(box.minX, b.minX);
    box.minY = Math.min(box.minY, b.minY);
    box.maxX = Math.max(box.maxX, b.maxX);
    box.maxY = Math.max(box.maxY, b.maxY);
  }
  return box;
}

export function boxContains(box: Box, x: number, y: number, margin = 0): boolean {
  return x >= box.minX - margin && x <= box.maxX + margin && y >= box.minY - margin && y <= box.maxY + margin;
}

/** Lowest ink on a page (page units), so the page can grow to show it. */
export function lowestInk(strokes: readonly Stroke[]): number {
  let max = 0;
  for (const stroke of strokes) {
    for (const point of stroke.points) {
      if (point[1] > max) {
        max = point[1];
      }
    }
  }
  return max;
}

function distanceToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Stroke-level eraser: true when (x, y) in page units touches the stroke. */
export function strokeHit(stroke: Stroke, x: number, y: number, radius = ERASER_RADIUS): boolean {
  const reach = radius + stroke.width / 2;
  const { points } = stroke;
  if (points.length === 1) {
    return Math.hypot(points[0][0] - x, points[0][1] - y) <= reach;
  }
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (distanceToSegment(x, y, a[0], a[1], b[0], b[1]) <= reach) {
      return true;
    }
  }
  return false;
}

export function strokesHitBy(
  strokes: readonly Stroke[],
  x: number,
  y: number,
  skip: ReadonlySet<string>,
  radius = ERASER_RADIUS
): string[] {
  const hits: string[] = [];
  for (const stroke of strokes) {
    if (!skip.has(stroke.id) && strokeHit(stroke, x, y, radius)) {
      hits.push(stroke.id);
    }
  }
  return hits;
}

/**
 * Adds points along segments longer than `step`, so a cut can fall between two stored points
 * (snapped shapes keep only their corners; fast strokes have long gaps).
 */
function densify(points: readonly StrokePoint[], step: number): StrokePoint[] {
  const out: StrokePoint[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const b = points[i];
    if (i > 0) {
      const a = points[i - 1];
      const steps = Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / step);
      for (let s = 1; s < steps; s += 1) {
        const t = s / steps;
        out.push([
          Math.round(a[0] + (b[0] - a[0]) * t),
          Math.round(a[1] + (b[1] - a[1]) * t),
          Math.round((a[2] + (b[2] - a[2]) * t) * 100) / 100,
        ]);
      }
    }
    out.push(b);
  }
  return out;
}

/**
 * Area eraser: cuts away every part of the strokes within `radius` of (x, y). Strokes that are
 * not touched keep their identity; a touched stroke is replaced by the pieces that remain (new
 * ids), or disappears. Returns `null` when nothing was touched.
 */
export function eraseArea(
  strokes: readonly Stroke[],
  x: number,
  y: number,
  radius: number
): { removed: Set<string>; added: Stroke[] } | null {
  const removed = new Set<string>();
  const added: Stroke[] = [];
  for (const stroke of strokes) {
    const reach = radius + stroke.width / 2;
    const box = strokeBox(stroke);
    if (!boxContains(box, x, y, radius)) {
      continue;
    }
    const pieces: StrokePoint[][] = [];
    let current: StrokePoint[] = [];
    let touched = false;
    for (const point of densify(stroke.points, Math.max(2, radius / 2))) {
      if (Math.hypot(point[0] - x, point[1] - y) <= reach) {
        touched = true;
        if (current.length > 0) {
          pieces.push(current);
          current = [];
        }
      } else {
        current.push(point);
      }
    }
    if (current.length > 0) {
      pieces.push(current);
    }
    if (!touched) {
      continue;
    }
    // A closed loop (a snapped shape, a circled word) starts and ends at the same point: its
    // first and last pieces are one piece of line.
    const first = stroke.points[0];
    const last = stroke.points[stroke.points.length - 1];
    if (pieces.length >= 2 && Math.hypot(first[0] - last[0], first[1] - last[1]) <= 2) {
      const head = pieces.shift() as StrokePoint[];
      const tail = pieces.pop() as StrokePoint[];
      if (head[0] === stroke.points[0] && tail[tail.length - 1] === last) {
        pieces.push([...tail, ...head.slice(1)]);
      } else {
        pieces.unshift(head);
        pieces.push(tail);
      }
    }
    removed.add(stroke.id);
    for (const piece of pieces) {
      // A lone point left between two cuts is just a speck; drop it.
      if (piece.length >= 2) {
        // A cut shape is no longer that shape, but keeps its even line.
        added.push({ ...stroke, id: newId(), points: piece });
      }
    }
  }
  return removed.size > 0 ? { removed, added } : null;
}

/** Ray casting: whether (x, y) is inside the closed polygon. */
export function pointInPolygon(x: number, y: number, polygon: readonly StrokePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Strokes the lasso loop encloses: at least half of their points inside it. */
export function strokesInLasso(strokes: readonly Stroke[], loop: readonly StrokePoint[]): string[] {
  if (loop.length < 3) {
    return [];
  }
  const ids: string[] = [];
  for (const stroke of strokes) {
    let inside = 0;
    for (const [x, y] of stroke.points) {
      if (pointInPolygon(x, y, loop)) {
        inside += 1;
      }
    }
    if (inside * 2 >= stroke.points.length) {
      ids.push(stroke.id);
    }
  }
  return ids;
}

export function translateStroke(stroke: Stroke, dx: number, dy: number): Stroke {
  return {
    ...stroke,
    points: stroke.points.map(([x, y, p]) => [Math.round(x + dx), Math.round(y + dy), p]),
  };
}

/** Rotates a stroke by `angle` radians around (cx, cy). */
export function rotateStroke(stroke: Stroke, angle: number, cx: number, cy: number): Stroke {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    ...stroke,
    points: stroke.points.map(([x, y, p]) => {
      const dx = x - cx;
      const dy = y - cy;
      return [Math.round(cx + dx * cos - dy * sin), Math.round(cy + dx * sin + dy * cos), p];
    }),
  };
}
