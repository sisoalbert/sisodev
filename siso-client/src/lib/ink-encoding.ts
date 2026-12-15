/**
 * Compact text encoding for stroke points in `canvas_v2` notes.
 *
 * A stroke's points `[x, y, pressure]` become integers (x and y in whole page units, pressure
 * 0–100), the first point absolute and every later one as the difference from the one before.
 * Each integer is written as a base64 VLQ (the scheme JavaScript source maps use): small
 * differences, which is almost all of them, take one character. A point usually costs 3
 * characters instead of ~14 in `canvas_v1`'s JSON arrays.
 *
 * The server decodes the same format to check it (`siso-backend/src/lib/canvas.ts`).
 */

import type { StrokePoint } from '@/lib/canvas-note';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VALUES = new Map([...ALPHABET].map((char, index) => [char, index]));
const CONTINUE = 32;
const MASK = 31;

function writeVlq(value: number, out: string[]): void {
  // Sign in the lowest bit, so small negative numbers stay small.
  let vlq = value < 0 ? (-value << 1) | 1 : value << 1;
  do {
    let digit = vlq & MASK;
    vlq >>>= 5;
    if (vlq > 0) {
      digit |= CONTINUE;
    }
    out.push(ALPHABET[digit]);
  } while (vlq > 0);
}

/** Integers from a VLQ string, or `null` if it is not well formed. */
export function decodeVlq(text: string): number[] | null {
  const values: number[] = [];
  let value = 0;
  let shift = 0;
  for (const char of text) {
    const digit = VALUES.get(char);
    if (digit === undefined || shift > 25) {
      return null;
    }
    value += (digit & MASK) << shift;
    if (digit & CONTINUE) {
      shift += 5;
      continue;
    }
    values.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return shift === 0 ? values : null;
}

export function encodePoints(points: readonly StrokePoint[]): string {
  const out: string[] = [];
  let px = 0;
  let py = 0;
  let pp = 0;
  for (const [x, y, pressure] of points) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    const ip = Math.max(0, Math.min(100, Math.round(pressure * 100)));
    writeVlq(ix - px, out);
    writeVlq(iy - py, out);
    writeVlq(ip - pp, out);
    px = ix;
    py = iy;
    pp = ip;
  }
  return out.join('');
}

/** Points of an encoded stroke, or `null` if the text is not a whole number of points. */
export function decodePoints(text: string): StrokePoint[] | null {
  const values = decodeVlq(text);
  if (!values || values.length % 3 !== 0) {
    return null;
  }
  const points: StrokePoint[] = [];
  let x = 0;
  let y = 0;
  let p = 0;
  for (let i = 0; i < values.length; i += 3) {
    x += values[i];
    y += values[i + 1];
    p += values[i + 2];
    points.push([x, y, p / 100]);
  }
  return points;
}
