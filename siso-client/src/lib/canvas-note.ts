/**
 * `canvas_v1`: the multi-page note document. One JSON payload holds every page's keyboard text
 * and pen strokes, so a note drawn with an S Pen on Android renders the same on web and iOS.
 *
 * Coordinates are in page units, not pixels: a page is always `PAGE_WIDTH` units wide and at
 * least `PAGE_HEIGHT` tall (A4, 1 : 1.414). Each surface scales by `pixelWidth / PAGE_WIDTH`.
 * The server validates the same shape (`siso-backend/src/lib/validation.ts`).
 */

import { toPlainText } from '@/lib/rich-text';

export const CANVAS_FORMAT = 'canvas_v1';
export type NoteFormat = 'markdown' | typeof CANVAS_FORMAT;

export const PAGE_WIDTH = 1000;
export const PAGE_HEIGHT = 1414;
/** Keyboard text layer, in page units, so it scales with the ink it sits under. */
export const PAGE_PADDING = 56;
export const TEXT_FONT_SIZE = 34;
export const TEXT_LINE_HEIGHT = 50;

export const MAX_PAGES = 100;
export const MAX_PAGE_TEXT_LENGTH = 10_000;
export const MAX_STROKES_PER_PAGE = 5_000;
export const MAX_POINTS_PER_STROKE = 5_000;

export const INK_COLORS = [
  { label: 'Black', value: '#111111' },
  { label: 'Red', value: '#E5252A' },
  { label: 'Green', value: '#22C55E' },
] as const;
export type InkColor = (typeof INK_COLORS)[number]['value'];

/** Pen width in page units (≈ 2 px on a 600 px wide page). */
export const PEN_WIDTH = 3.5;
/** How close (page units) the eraser must pass to a stroke to remove it. */
export const ERASER_RADIUS = 16;
/** Points closer than this to the previous one are dropped, which keeps payloads small. */
const MIN_POINT_DISTANCE = 1.5;

/** `[x, y, pressure]`, x and y in page units (integers), pressure 0–1 (two decimals). */
export type StrokePoint = [number, number, number];

export interface Stroke {
  id: string;
  /** One of `INK_COLORS` when drawn here; any `#RRGGBB` is accepted from storage. */
  color: string;
  width: number;
  points: StrokePoint[];
}

export interface NotePage {
  id: string;
  /** Keyboard text layer. */
  text: string;
  /** Pen ink layer, drawn on top of the text. */
  strokes: Stroke[];
}

export type PageInsertPosition = 'top' | 'bottom';

export interface CanvasNotePayload {
  version: 1;
  insertDefault: PageInsertPosition;
  pages: NotePage[];
}

export function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function createPage(text = ''): NotePage {
  return { id: newId(), text, strokes: [] };
}

export function createEmptyDoc(insertDefault: PageInsertPosition = 'bottom'): CanvasNotePayload {
  return { version: 1, insertDefault, pages: [createPage()] };
}

/** Splits long text at line breaks so each piece fits on one page. */
function splitIntoPages(text: string): NotePage[] {
  if (text.length <= MAX_PAGE_TEXT_LENGTH) {
    return [createPage(text)];
  }
  const pages: NotePage[] = [];
  let rest = text;
  while (rest.length > 0 && pages.length < MAX_PAGES) {
    let cut = MAX_PAGE_TEXT_LENGTH;
    if (rest.length > cut) {
      const lineBreak = rest.lastIndexOf('\n', cut);
      cut = lineBreak > cut / 2 ? lineBreak + 1 : cut;
    }
    pages.push(createPage(rest.slice(0, cut)));
    rest = rest.slice(cut);
  }
  return pages;
}

function isPoint(value: unknown): value is StrokePoint {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

function sanitizeStroke(value: unknown): Stroke | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { id, color, width, points } = value as Record<string, unknown>;
  if (typeof id !== 'string' || typeof color !== 'string' || typeof width !== 'number') {
    return null;
  }
  if (!Array.isArray(points)) {
    return null;
  }
  const valid = points.filter(isPoint);
  return valid.length > 0 ? { id, color, width, points: valid } : null;
}

function sanitizeDoc(value: unknown): CanvasNotePayload | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.pages)) {
    return null;
  }
  const pages: NotePage[] = [];
  for (const raw of record.pages) {
    if (typeof raw !== 'object' || raw === null) {
      continue;
    }
    const { id, text, strokes } = raw as Record<string, unknown>;
    pages.push({
      id: typeof id === 'string' && id !== '' ? id : newId(),
      text: typeof text === 'string' ? text : '',
      strokes: Array.isArray(strokes)
        ? strokes.map(sanitizeStroke).filter((s): s is Stroke => s !== null)
        : [],
    });
  }
  return {
    version: 1,
    insertDefault: record.insertDefault === 'top' ? 'top' : 'bottom',
    pages: pages.length > 0 ? pages : [createPage()],
  };
}

/**
 * Reads a stored note into a canvas document. Markdown notes (and anything unreadable) become
 * text pages, so older notes open in the canvas editor and are saved as `canvas_v1` on the
 * first edit. Markdown markers are kept as typed text, so nothing is lost.
 */
export function parseNoteContent(content: string, format: NoteFormat | undefined): CanvasNotePayload {
  if (format === CANVAS_FORMAT) {
    try {
      const doc = sanitizeDoc(JSON.parse(content));
      if (doc) {
        return doc;
      }
    } catch {
      // Fall through and keep the raw text visible rather than losing it.
    }
  }
  return { version: 1, insertDefault: 'bottom', pages: splitIntoPages(content) };
}

export function serializeDoc(doc: CanvasNotePayload): string {
  return JSON.stringify(doc);
}

/** All typed text, page by page: what the AI summary reads. */
export function docPlainText(doc: CanvasNotePayload): string {
  return doc.pages
    .map((page) => page.text.trim())
    .filter((text) => text !== '')
    .join('\n\n');
}

export function docHasInk(doc: CanvasNotePayload): boolean {
  return doc.pages.some((page) => page.strokes.length > 0);
}

export function isDocEmpty(doc: CanvasNotePayload): boolean {
  return doc.pages.every((page) => page.text.trim() === '' && page.strokes.length === 0);
}

/** Plain-text list preview for a note's stored content, in either format. */
export function notePreview(content: string, format: NoteFormat | undefined, length = 200): string {
  if (format === CANVAS_FORMAT) {
    return parseNoteContent(content, format)
      .pages.map((page) => page.text.trim())
      .filter((text) => text !== '')
      .join('\n')
      .slice(0, length);
  }
  return content.slice(0, length);
}

/** Display text for a list preview. Markdown previews lose their markers; canvas ones are plain. */
export function previewText(preview: string, format: NoteFormat | undefined): string {
  return format === CANVAS_FORMAT ? preview.replace(/\s+/g, ' ').trim() : toPlainText(preview);
}

// ---------------------------------------------------------------------------------------------
// Immutable document edits. Every function returns a new document and leaves the input as is,
// which is what the undo stack relies on.

export function addPage(
  doc: CanvasNotePayload,
  position: PageInsertPosition,
  page: NotePage = createPage()
): CanvasNotePayload {
  if (doc.pages.length >= MAX_PAGES) {
    return doc;
  }
  return {
    ...doc,
    pages: position === 'top' ? [page, ...doc.pages] : [...doc.pages, page],
  };
}

export function removePage(doc: CanvasNotePayload, pageId: string): CanvasNotePayload {
  if (doc.pages.length <= 1) {
    return doc;
  }
  return { ...doc, pages: doc.pages.filter((page) => page.id !== pageId) };
}

export function movePage(doc: CanvasNotePayload, pageId: string, offset: number): CanvasNotePayload {
  const from = doc.pages.findIndex((page) => page.id === pageId);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= doc.pages.length) {
    return doc;
  }
  const pages = [...doc.pages];
  const [page] = pages.splice(from, 1);
  pages.splice(to, 0, page);
  return { ...doc, pages };
}

function updatePage(
  doc: CanvasNotePayload,
  pageId: string,
  update: (page: NotePage) => NotePage
): CanvasNotePayload {
  return {
    ...doc,
    pages: doc.pages.map((page) => (page.id === pageId ? update(page) : page)),
  };
}

export function setPageText(doc: CanvasNotePayload, pageId: string, text: string): CanvasNotePayload {
  return updatePage(doc, pageId, (page) => ({ ...page, text: text.slice(0, MAX_PAGE_TEXT_LENGTH) }));
}

export function addStroke(doc: CanvasNotePayload, pageId: string, stroke: Stroke): CanvasNotePayload {
  return updatePage(doc, pageId, (page) =>
    page.strokes.length >= MAX_STROKES_PER_PAGE ? page : { ...page, strokes: [...page.strokes, stroke] }
  );
}

export function removeStrokes(
  doc: CanvasNotePayload,
  pageId: string,
  strokeIds: ReadonlySet<string>
): CanvasNotePayload {
  return updatePage(doc, pageId, (page) => ({
    ...page,
    strokes: page.strokes.filter((stroke) => !strokeIds.has(stroke.id)),
  }));
}

export function setInsertDefault(
  doc: CanvasNotePayload,
  insertDefault: PageInsertPosition
): CanvasNotePayload {
  return { ...doc, insertDefault };
}

// ---------------------------------------------------------------------------------------------
// Stroke geometry, shared by the web canvas and the native SVG renderer.

/** Converts a pixel position on a page of `pixelWidth` to a stored point. */
export function toStrokePoint(
  x: number,
  y: number,
  pressure: number,
  pixelWidth: number
): StrokePoint {
  const scale = PAGE_WIDTH / pixelWidth;
  const p = Number.isFinite(pressure) && pressure > 0 ? Math.min(1, pressure) : 0.5;
  return [Math.round(x * scale), Math.round(y * scale), Math.round(p * 100) / 100];
}

/** Adds a point unless it is too close to the previous one. Returns whether it was added. */
export function appendPoint(points: StrokePoint[], point: StrokePoint): boolean {
  const last = points[points.length - 1];
  if (points.length >= MAX_POINTS_PER_STROKE) {
    return false;
  }
  if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) < MIN_POINT_DISTANCE) {
    return false;
  }
  points.push(point);
  return true;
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
  skip: ReadonlySet<string>
): string[] {
  const hits: string[] = [];
  for (const stroke of strokes) {
    if (!skip.has(stroke.id) && strokeHit(stroke, x, y)) {
      hits.push(stroke.id);
    }
  }
  return hits;
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * SVG path data for a stroke scaled by `scale` (pixels per page unit), smoothed with quadratic
 * curves through segment midpoints. The web canvas traces the same curve.
 */
export function strokePath(points: readonly StrokePoint[], scale: number): string {
  if (points.length === 0) {
    return '';
  }
  const [first] = points;
  if (points.length === 1) {
    // A dot: a zero-length line with round caps.
    const x = round(first[0] * scale);
    const y = round(first[1] * scale);
    return `M${x} ${y}L${x + 0.1} ${y}`;
  }
  let d = `M${round(first[0] * scale)} ${round(first[1] * scale)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    d += `Q${round(x1 * scale)} ${round(y1 * scale)} ${round(((x1 + x2) / 2) * scale)} ${round(((y1 + y2) / 2) * scale)}`;
  }
  const last = points[points.length - 1];
  d += `L${round(last[0] * scale)} ${round(last[1] * scale)}`;
  return d;
}

/** Height of a page in page units: A4, or taller when its text runs past the bottom. */
export function pageHeightUnits(textHeightUnits: number): number {
  return Math.max(PAGE_HEIGHT, Math.ceil(textHeightUnits + PAGE_PADDING * 2));
}

// ---------------------------------------------------------------------------------------------
// SVG image of a page's ink (native renders it with expo-image; no SVG native module needed).

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 of an ASCII string (SVG markup built here is always ASCII). */
function base64Ascii(text: string): string {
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

/**
 * A `data:` URI of an SVG with the given strokes, in page units (`viewBox` 1000 wide), so the
 * URI only changes when the ink changes, never with the screen size. Base64 because Android's
 * image loader only reads base64 data URIs.
 */
export function strokesSvgUri(strokes: readonly Stroke[], heightUnits: number): string {
  const height = Math.max(1, Math.ceil(heightUnits));
  let paths = '';
  for (const stroke of strokes) {
    const color = SAFE_COLOR.test(stroke.color) ? stroke.color : '#111111';
    const width = Math.max(0.5, Math.min(100, stroke.width));
    paths += `<path d="${strokePath(stroke.points, 1)}" stroke="${color}" stroke-width="${width}"/>`;
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_WIDTH}" height="${height}" ` +
    `viewBox="0 0 ${PAGE_WIDTH} ${height}" preserveAspectRatio="none">` +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
  return `data:image/svg+xml;base64,${base64Ascii(svg)}`;
}
