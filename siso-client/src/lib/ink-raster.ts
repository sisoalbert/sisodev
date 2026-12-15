/**
 * Renders strokes into a small black-and-white PNG, in plain JavaScript, so "Convert to text"
 * can send handwriting to a vision model from every platform without a native drawing module.
 *
 * The image is 1 bit per pixel (ink or paper) and stored without compression, which keeps the
 * encoder tiny: a 1024 × 512 image is about 66 KB, ~88 KB as base64.
 */

import type { Stroke } from '@/lib/canvas-note';
import { strokesBox } from '@/lib/ink-geometry';

const MAX_SIDE = 1024;
const MARGIN = 24; // page units around the ink
const MAX_UPSCALE = 2;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function u32(value: number): number[] {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typed = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i += 1) {
    typed[i] = type.charCodeAt(i);
  }
  typed.set(data, 4);
  const out = new Uint8Array(12 + data.length);
  out.set(u32(data.length), 0);
  out.set(typed, 4);
  out.set(u32(crc32(typed)), 8 + data.length);
  return out;
}

/** zlib stream of "stored" (uncompressed) deflate blocks. */
function zlibStored(data: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(data.length / 65535));
  const out = new Uint8Array(2 + data.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let o = 2;
  for (let i = 0; i < blocks; i += 1) {
    const start = i * 65535;
    const length = Math.min(65535, data.length - start);
    out[o] = i === blocks - 1 ? 1 : 0;
    out[o + 1] = length & 255;
    out[o + 2] = length >>> 8;
    out[o + 3] = ~length & 255;
    out[o + 4] = (~length >>> 8) & 255;
    out.set(data.subarray(start, start + length), o + 5);
    o += 5 + length;
  }
  out.set(u32(adler32(data)), o);
  return out;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? BASE64[n & 63] : '=';
  }
  return out;
}

/** Encodes a 1-bit bitmap (`1` = ink) as PNG bytes, ink black on white. */
export function encodeBitmapPng(ink: Uint8Array, width: number, height: number): Uint8Array {
  const rowBytes = Math.ceil(width / 8);
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (rowBytes + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      if (!ink[y * width + x]) {
        raw[row + 1 + (x >> 3)] |= 0x80 >> (x & 7); // 1 = white in 1-bit greyscale
      }
    }
  }
  const header = new Uint8Array([...u32(width), ...u32(height), 1, 0, 0, 0, 0]);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function stampDisc(ink: Uint8Array, width: number, height: number, cx: number, cy: number, r: number) {
  const minX = Math.max(0, Math.floor(cx - r));
  const maxX = Math.min(width - 1, Math.ceil(cx + r));
  const minY = Math.max(0, Math.floor(cy - r));
  const maxY = Math.min(height - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) {
        ink[y * width + x] = 1;
      }
    }
  }
}

/**
 * A PNG `data:` URL of the strokes, cropped to their ink with a margin and scaled so the long
 * side is at most 1024 px. Returns `null` when there is nothing to draw.
 */
export function strokesToPngDataUrl(strokes: readonly Stroke[]): string | null {
  const box = strokesBox(strokes);
  if (!box) {
    return null;
  }
  const w = box.maxX - box.minX + MARGIN * 2;
  const h = box.maxY - box.minY + MARGIN * 2;
  const scale = Math.min(MAX_UPSCALE, MAX_SIDE / Math.max(w, h));
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const ink = new Uint8Array(width * height);
  const ox = box.minX - MARGIN;
  const oy = box.minY - MARGIN;
  for (const stroke of strokes) {
    if (stroke.tool === 'highlighter') {
      continue; // Highlights mark text; they are not writing.
    }
    const r = Math.max(1.2, (stroke.width * scale) / 2);
    const step = Math.max(0.5, r / 2);
    const pts = stroke.points.map(([x, y]) => [(x - ox) * scale, (y - oy) * scale]);
    stampDisc(ink, width, height, pts[0][0], pts[0][1], r);
    for (let i = 1; i < pts.length; i += 1) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
      for (let s = 1; s <= steps; s += 1) {
        const t = s / steps;
        stampDisc(ink, width, height, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r);
      }
    }
  }
  return `data:image/png;base64,${bytesToBase64(encodeBitmapPng(ink, width, height))}`;
}
