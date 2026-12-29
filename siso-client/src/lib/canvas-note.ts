/**
 * The multi-page note document. One JSON payload holds every page's rich text (Markdown) and pen
 * strokes, so a note drawn with an S Pen on Android renders the same on web and iOS.
 *
 * Coordinates are in page units, not pixels: a page is always `PAGE_WIDTH` units wide and at
 * least `PAGE_HEIGHT` tall (A4, 1 : 1.414). Each surface scales by `pixelWidth / PAGE_WIDTH`.
 *
 * Two stored versions exist. `canvas_v1` keeps points as JSON `[x, y, pressure]` arrays and has
 * one kind of pen. `canvas_v2` (written by this client) adds a pen type per stroke, an optional
 * snapped shape, and encodes points compactly (`ink-encoding.ts`). Both load into the same
 * in-memory `CanvasNotePayload`. The server validates both (`siso-backend/src/lib/canvas.ts`).
 */

import { decodePoints, encodePoints } from '@/lib/ink-encoding';
import { markdownToPlainText, plainTextToMarkdown } from '@/lib/markdown-text';
import { type AssetRef, MAX_ASSETS } from '@/lib/note-assets';
import {
  imageIds,
  insertImageAfterText,
  insertSketchAfterText,
  removeImage,
  removeSketch,
  sketchIds,
} from '@/lib/sketch-blocks';
import { toPlainText } from '@/lib/rich-text';

export const CANVAS_FORMAT = 'canvas_v2';
export const LEGACY_CANVAS_FORMAT = 'canvas_v1';
export type NoteFormat = 'markdown' | typeof LEGACY_CANVAS_FORMAT | typeof CANVAS_FORMAT;

export function isCanvasFormat(format: NoteFormat | undefined): boolean {
  return format === CANVAS_FORMAT || format === LEGACY_CANVAS_FORMAT;
}

export const PAGE_WIDTH = 1000;
export const PAGE_HEIGHT = 1414;
/** Keyboard text layer, in page units, so it scales with the ink it sits under. */
export const PAGE_PADDING = 56;
export const TEXT_FONT_SIZE = 34;
export const TEXT_LINE_HEIGHT = 50;

export const MAX_PAGES = 100;
/** Plain-text mirror of a page (`text` in the stored JSON). */
export const MAX_PAGE_TEXT_LENGTH = 10_000;
/** Rich text of a page: formatting markers take room on top of the words. */
export const MAX_PAGE_MARKDOWN_LENGTH = 20_000;
export const MAX_STROKES_PER_PAGE = 5_000;
export const MAX_POINTS_PER_STROKE = 5_000;

/** Sketch blocks: a drawing box inside the text flow, `PAGE_WIDTH` units wide. */
export const MAX_INK_BLOCKS = 100;
export const DEFAULT_INK_HEIGHT = 420;
export const MIN_INK_HEIGHT = 120;
export const MAX_INK_HEIGHT = 6_000;
/** How much taller "Add space" makes a sketch block. */
export const INK_HEIGHT_STEP = 240;

// ---------------------------------------------------------------------------------------------
// Pens

/** How a stroke is drawn. `highlighter` is translucent and sits under the other ink. */
export type PenType = 'pen' | 'fountain' | 'pencil' | 'highlighter';
export const PEN_TYPES: readonly PenType[] = ['pen', 'fountain', 'pencil', 'highlighter'];

/** A stroke snapped to a clean shape by "Auto-fix shapes": drawn with an even width. */
export type ShapeKind = 'line' | 'rectangle' | 'ellipse' | 'triangle';
export const SHAPE_KINDS: readonly ShapeKind[] = ['line', 'rectangle', 'ellipse', 'triangle'];

/** The quick swatches on the toolbar, cycled by the S Pen side button. */
export const INK_COLORS = [
  { label: 'Black', value: '#111111' },
  { label: 'Red', value: '#E5252A' },
  { label: 'Green', value: '#22C55E' },
] as const;

/** The full palette in the pen settings. */
export const PEN_COLORS = [
  { label: 'Black', value: '#111111' },
  { label: 'Grey', value: '#6B7280' },
  { label: 'Red', value: '#E5252A' },
  { label: 'Orange', value: '#F97316' },
  { label: 'Yellow', value: '#EAB308' },
  { label: 'Green', value: '#22C55E' },
  { label: 'Teal', value: '#14B8A6' },
  { label: 'Blue', value: '#2563EB' },
  { label: 'Purple', value: '#7C3AED' },
  { label: 'Pink', value: '#EC4899' },
] as const;

export const HIGHLIGHTER_COLORS = [
  { label: 'Yellow', value: '#FDE047' },
  { label: 'Green', value: '#86EFAC' },
  { label: 'Pink', value: '#F9A8D4' },
  { label: 'Blue', value: '#93C5FD' },
  { label: 'Orange', value: '#FDBA74' },
] as const;

/** Stroke widths offered for each pen, in page units (1000 to a page width). */
export const PEN_SIZES: Record<PenType, readonly number[]> = {
  pen: [2.5, 3.5, 5, 8, 12],
  fountain: [3, 4.5, 6.5, 9, 13],
  pencil: [2, 3, 4, 6, 9],
  highlighter: [14, 20, 28, 36, 48],
};

/** Used for `canvas_v1` strokes, which had one pen of this width. */
export const PEN_WIDTH = 3.5;

/** Eraser reach in page units, per size step. */
export const ERASER_SIZES = [10, 16, 28, 44, 64] as const;
/** How close (page units) the stroke eraser must pass to a stroke to remove it. */
export const ERASER_RADIUS = 16;

/** Points closer than this to the previous one are dropped, which keeps payloads small. */
const MIN_POINT_DISTANCE = 1.5;

// ---------------------------------------------------------------------------------------------
// Document

/** `[x, y, pressure]`, x and y in page units (integers), pressure 0–1 (two decimals). */
export type StrokePoint = [number, number, number];

export interface Stroke {
  id: string;
  tool: PenType;
  /** Any `#RRGGBB`. */
  color: string;
  width: number;
  points: StrokePoint[];
  /** Set when the stroke was snapped to a shape; its points then trace that shape. */
  shape?: ShapeKind;
}

export interface NotePage {
  id: string;
  /** Keyboard text layer, as Markdown. Stored next to a plain-text mirror (`text`). */
  markdown: string;
  /** Pen ink layer, drawn on top of the text. */
  strokes: Stroke[];
  /** The text runs on from the page before (see `page-flow.ts`). Never set on the first page. */
  continues?: true;
}

/** A sketch block: strokes in the block's own box (1000 wide, `height` tall), in page units. */
export interface InkBlock {
  id: string;
  height: number;
  strokes: Stroke[];
}

export type PageInsertPosition = 'top' | 'bottom';

export interface CanvasNotePayload {
  version: 2;
  insertDefault: PageInsertPosition;
  pages: NotePage[];
  /** Sketch blocks by id; a page's Markdown points at them with `![sketch](siso-ink://<id>)`. */
  inks: Record<string, InkBlock>;
  /** Photos by id; a page's Markdown points at them with `![photo](siso-asset://<id>)`. */
  assets: Record<string, AssetRef>;
}

export function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function createPage(markdown = ''): NotePage {
  return { id: newId(), markdown, strokes: [] };
}

export function createEmptyDoc(insertDefault: PageInsertPosition = 'bottom'): CanvasNotePayload {
  return { version: 2, insertDefault, pages: [createPage()], inks: {}, assets: {} };
}

/** Splits long Markdown at line breaks so each piece fits on one page. */
function splitIntoPages(text: string): NotePage[] {
  if (text.length <= MAX_PAGE_MARKDOWN_LENGTH) {
    return [createPage(text)];
  }
  const pages: NotePage[] = [];
  let rest = text;
  while (rest.length > 0 && pages.length < MAX_PAGES) {
    let cut = MAX_PAGE_MARKDOWN_LENGTH;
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

function sanitizeStroke(value: unknown, version: 1 | 2): Stroke | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { id, tool, color, width, points, shape } = value as Record<string, unknown>;
  if (typeof id !== 'string' || typeof color !== 'string' || typeof width !== 'number') {
    return null;
  }
  let decoded: StrokePoint[] | null = null;
  if (version === 1 && Array.isArray(points)) {
    decoded = points.filter(isPoint);
  } else if (version === 2 && typeof points === 'string') {
    decoded = decodePoints(points);
  }
  if (!decoded || decoded.length === 0) {
    return null;
  }
  const stroke: Stroke = {
    id,
    tool: PEN_TYPES.includes(tool as PenType) ? (tool as PenType) : 'pen',
    color,
    width,
    points: decoded,
  };
  if (SHAPE_KINDS.includes(shape as ShapeKind)) {
    stroke.shape = shape as ShapeKind;
  }
  return stroke;
}

function sanitizeDoc(value: unknown): CanvasNotePayload | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const version = record.version;
  if ((version !== 1 && version !== 2) || !Array.isArray(record.pages)) {
    return null;
  }
  const pages: NotePage[] = [];
  for (const raw of record.pages) {
    if (typeof raw !== 'object' || raw === null) {
      continue;
    }
    const { id, text, markdown, strokes, continues } = raw as Record<string, unknown>;
    pages.push({
      ...(continues === true && pages.length > 0 ? { continues } : null),
      id: typeof id === 'string' && id !== '' ? id : newId(),
      // Pages saved by an app without rich text only have the plain `text`; its characters
      // are escaped so none of them turns into formatting.
      markdown:
        typeof markdown === 'string'
          ? markdown
          : typeof text === 'string'
            ? plainTextToMarkdown(text)
            : '',
      strokes: Array.isArray(strokes)
        ? strokes.map((s) => sanitizeStroke(s, version)).filter((s): s is Stroke => s !== null)
        : [],
    });
  }
  const inks: Record<string, InkBlock> = {};
  if (version === 2 && typeof record.inks === 'object' && record.inks !== null) {
    for (const raw of Object.values(record.inks as Record<string, unknown>)) {
      if (typeof raw !== 'object' || raw === null) {
        continue;
      }
      const { id, height, strokes } = raw as Record<string, unknown>;
      if (typeof id !== 'string' || id === '' || typeof height !== 'number') {
        continue;
      }
      inks[id] = {
        id,
        height: Math.min(MAX_INK_HEIGHT, Math.max(MIN_INK_HEIGHT, height)),
        strokes: Array.isArray(strokes)
          ? strokes.map((s) => sanitizeStroke(s, 2)).filter((s): s is Stroke => s !== null)
          : [],
      };
    }
  }
  const assets: Record<string, AssetRef> = {};
  if (version === 2 && typeof record.assets === 'object' && record.assets !== null) {
    for (const raw of Object.values(record.assets as Record<string, unknown>)) {
      if (typeof raw !== 'object' || raw === null) {
        continue;
      }
      const { id, mime, bytes, width, height } = raw as Record<string, unknown>;
      if (
        typeof id === 'string' &&
        id !== '' &&
        typeof mime === 'string' &&
        typeof bytes === 'number' &&
        typeof width === 'number' &&
        typeof height === 'number' &&
        width > 0 &&
        height > 0
      ) {
        assets[id] = { id, kind: 'image', mime, bytes, width, height };
      }
    }
  }
  return {
    version: 2,
    insertDefault: record.insertDefault === 'top' ? 'top' : 'bottom',
    pages: pages.length > 0 ? pages : [createPage()],
    inks,
    assets,
  };
}

/**
 * Reads a stored note into a canvas document. Markdown notes become pages of rich text (the
 * old Markdown subset is valid Markdown), and unreadable canvas content becomes text pages, so
 * older notes open in the canvas editor and are saved as `canvas_v2` on the first edit.
 * `canvas_v1` notes load as they are and are rewritten as `canvas_v2` on their first edit.
 */
export function parseNoteContent(content: string, format: NoteFormat | undefined): CanvasNotePayload {
  if (isCanvasFormat(format)) {
    try {
      const doc = sanitizeDoc(JSON.parse(content));
      if (doc) {
        return doc;
      }
    } catch {
      // Fall through and keep the raw text visible rather than losing it.
    }
    return {
      version: 2,
      insertDefault: 'bottom',
      pages: splitIntoPages(plainTextToMarkdown(content)),
      inks: {},
      assets: {},
    };
  }
  return { version: 2, insertDefault: 'bottom', pages: splitIntoPages(content), inks: {}, assets: {} };
}

function serializeStroke(stroke: Stroke): Record<string, unknown> {
  const stored: Record<string, unknown> = {
    id: stroke.id,
    tool: stroke.tool,
    color: stroke.color,
    width: Math.round(stroke.width * 100) / 100,
    points: encodePoints(stroke.points),
  };
  if (stroke.shape) {
    stored.shape = stroke.shape;
  }
  return stored;
}

/** The `canvas_v2` JSON for a document. Sketch blocks no page points at any more are dropped. */
export function serializeDoc(doc: CanvasNotePayload): string {
  const used = new Set(doc.pages.flatMap((page) => sketchIds(page.markdown)));
  const inks: Record<string, unknown> = {};
  for (const block of Object.values(doc.inks)) {
    if (used.has(block.id)) {
      inks[block.id] = {
        id: block.id,
        height: Math.round(block.height),
        strokes: block.strokes.map(serializeStroke),
      };
    }
  }
  // Photos no page points at any more are dropped; the server deletes their bytes on a later save.
  const usedAssets = new Set(doc.pages.flatMap((page) => imageIds(page.markdown)));
  const assets: Record<string, AssetRef> = {};
  for (const asset of Object.values(doc.assets)) {
    if (usedAssets.has(asset.id)) {
      assets[asset.id] = asset;
    }
  }
  return JSON.stringify({
    version: 2,
    insertDefault: doc.insertDefault,
    pages: doc.pages.map((page, index) => ({
      id: page.id,
      markdown: page.markdown,
      // The plain words of the page, for the list preview and apps that predate rich text.
      text: markdownToPlainText(page.markdown).slice(0, MAX_PAGE_TEXT_LENGTH),
      strokes: page.strokes.map(serializeStroke),
      ...(page.continues && index > 0 ? { continues: true } : null),
    })),
    inks,
    assets,
  });
}

/** All typed text, page by page, without formatting markers: what the AI summary reads. */
export function docPlainText(doc: CanvasNotePayload): string {
  return doc.pages.reduce((all, page) => {
    const text = markdownToPlainText(page.markdown);
    if (text === '' || all === '') {
      return all + text;
    }
    return `${all}${page.continues ? '\n' : '\n\n'}${text}`;
  }, '');
}

export function docHasInk(doc: CanvasNotePayload): boolean {
  return (
    doc.pages.some((page) => page.strokes.length > 0) ||
    Object.values(doc.inks).some((block) => block.strokes.length > 0)
  );
}

export function isDocEmpty(doc: CanvasNotePayload): boolean {
  return doc.pages.every((page) => page.markdown.trim() === '' && page.strokes.length === 0);
}

/** Plain-text list preview for a note's stored content, in any format. */
export function notePreview(content: string, format: NoteFormat | undefined, length = 200): string {
  if (isCanvasFormat(format)) {
    return parseNoteContent(content, format)
      .pages.map((page) => markdownToPlainText(page.markdown))
      .filter((text) => text !== '')
      .join('\n')
      .slice(0, length);
  }
  return content.slice(0, length);
}

/** Display text for a list preview. Markdown previews lose their markers; canvas ones are plain. */
export function previewText(preview: string, format: NoteFormat | undefined): string {
  return isCanvasFormat(format) ? preview.replace(/\s+/g, ' ').trim() : toPlainText(preview);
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

/** The page at `index` no longer follows the page it continued, so it stands on its own. */
function detachPage(pages: NotePage[], index: number): void {
  const page = pages[index];
  if (page?.continues) {
    const { continues: _, ...own } = page;
    pages[index] = own;
  }
}

export function removePage(doc: CanvasNotePayload, pageId: string): CanvasNotePayload {
  if (doc.pages.length <= 1) {
    return doc;
  }
  const index = doc.pages.findIndex((page) => page.id === pageId);
  if (index < 0) {
    return doc;
  }
  const pages = doc.pages.filter((page) => page.id !== pageId);
  // Text after a removed middle page still continues the page before it.
  if (!doc.pages[index].continues) {
    detachPage(pages, index);
  }
  return { ...doc, pages };
}

export function movePage(doc: CanvasNotePayload, pageId: string, offset: number): CanvasNotePayload {
  const from = doc.pages.findIndex((page) => page.id === pageId);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= doc.pages.length) {
    return doc;
  }
  const pages = [...doc.pages];
  const [page] = pages.splice(from, 1);
  detachPage(pages, from);
  pages.splice(to, 0, page);
  detachPage(pages, to);
  detachPage(pages, to + 1);
  return { ...doc, pages };
}

function updatePage(
  doc: CanvasNotePayload,
  pageId: string,
  update: (page: NotePage) => NotePage
): CanvasNotePayload {
  let changed = false;
  const pages = doc.pages.map((page) => {
    if (page.id !== pageId) {
      return page;
    }
    const next = update(page);
    changed = next !== page;
    return next;
  });
  return changed ? { ...doc, pages } : doc;
}

export function setPageMarkdown(doc: CanvasNotePayload, pageId: string, markdown: string): CanvasNotePayload {
  const next = markdown.slice(0, MAX_PAGE_MARKDOWN_LENGTH);
  return updatePage(doc, pageId, (page) => (page.markdown === next ? page : { ...page, markdown: next }));
}

/**
 * One change to a page's ink, from one gesture or one selection action (one undo step):
 * `remove` these strokes, then `add` these (new strokes, or edited copies with new ids), and
 * optionally replace the page's Markdown (handwriting converted to text).
 */
export type InkEdit = {
  remove?: ReadonlySet<string>;
  add?: readonly Stroke[];
  /** Replaces strokes in place, keeping their order (move, recolour, straighten). */
  replace?: ReadonlyMap<string, Stroke>;
  markdown?: string;
};

/** Applies the stroke part of an edit to a list of strokes. */
function editStrokes(current: Stroke[], edit: InkEdit): Stroke[] {
  let strokes = current;
  if (edit.replace && edit.replace.size > 0) {
    strokes = strokes.map((stroke) => edit.replace?.get(stroke.id) ?? stroke);
  }
  if (edit.remove && edit.remove.size > 0) {
    strokes = strokes.filter((stroke) => !edit.remove?.has(stroke.id));
  }
  if (edit.add && edit.add.length > 0) {
    const room = MAX_STROKES_PER_PAGE - strokes.length;
    if (room > 0) {
      strokes = [...strokes, ...edit.add.slice(0, room)];
    }
  }
  return strokes;
}

export function applyInkEdit(doc: CanvasNotePayload, pageId: string, edit: InkEdit): CanvasNotePayload {
  return updatePage(doc, pageId, (page) => {
    const strokes = editStrokes(page.strokes, edit);
    const markdown =
      edit.markdown === undefined ? page.markdown : edit.markdown.slice(0, MAX_PAGE_MARKDOWN_LENGTH);
    if (strokes === page.strokes && markdown === page.markdown) {
      return page;
    }
    return { ...page, strokes, markdown };
  });
}

// ---------------------------------------------------------------------------------------------
// Sketch blocks

/** Changes the strokes of a sketch block (`edit.markdown` does not apply to blocks). */
export function applyBlockInkEdit(doc: CanvasNotePayload, inkId: string, edit: InkEdit): CanvasNotePayload {
  const block = doc.inks[inkId];
  if (!block) {
    return doc;
  }
  const strokes = editStrokes(block.strokes, edit);
  return strokes === block.strokes ? doc : { ...doc, inks: { ...doc.inks, [inkId]: { ...block, strokes } } };
}

export function setInkHeight(doc: CanvasNotePayload, inkId: string, height: number): CanvasNotePayload {
  const block = doc.inks[inkId];
  const next = Math.round(Math.min(MAX_INK_HEIGHT, Math.max(MIN_INK_HEIGHT, height)));
  return !block || block.height === next
    ? doc
    : { ...doc, inks: { ...doc.inks, [inkId]: { ...block, height: next } } };
}

/**
 * Adds an empty sketch block after text segment `textIndex` of a page (see `sketch-blocks.ts`).
 * Returns the new document and the block's id, or `null` when the note is at its block limit.
 */
export function insertSketch(
  doc: CanvasNotePayload,
  pageId: string,
  textIndex: number
): { doc: CanvasNotePayload; inkId: string } | null {
  const page = doc.pages.find((p) => p.id === pageId);
  if (!page || Object.keys(doc.inks).length >= MAX_INK_BLOCKS) {
    return null;
  }
  const inkId = newId();
  const markdown = insertSketchAfterText(page.markdown, textIndex, inkId);
  if (markdown.length > MAX_PAGE_MARKDOWN_LENGTH) {
    return null;
  }
  const block: InkBlock = { id: inkId, height: DEFAULT_INK_HEIGHT, strokes: [] };
  const withBlock = { ...doc, inks: { ...doc.inks, [inkId]: block } };
  return { doc: setPageMarkdown(withBlock, pageId, markdown), inkId };
}

/** Takes a sketch block out of a page. The block's strokes stay in the document, so undo can restore it. */
export function deleteSketch(doc: CanvasNotePayload, pageId: string, inkId: string): CanvasNotePayload {
  const page = doc.pages.find((p) => p.id === pageId);
  return page ? setPageMarkdown(doc, pageId, removeSketch(page.markdown, inkId)) : doc;
}

/**
 * Adds a photo (already stored on the device) after text segment `textIndex` of a page.
 * Returns `null` when the note is at its photo limit or the page's Markdown is full.
 */
export function insertImage(
  doc: CanvasNotePayload,
  pageId: string,
  textIndex: number,
  asset: AssetRef
): CanvasNotePayload | null {
  const page = doc.pages.find((p) => p.id === pageId);
  if (!page || Object.keys(doc.assets).length >= MAX_ASSETS) {
    return null;
  }
  const markdown = insertImageAfterText(page.markdown, textIndex, asset.id);
  if (markdown.length > MAX_PAGE_MARKDOWN_LENGTH) {
    return null;
  }
  const withAsset = { ...doc, assets: { ...doc.assets, [asset.id]: asset } };
  return setPageMarkdown(withAsset, pageId, markdown);
}

/** Takes a photo out of a page. Its entry stays in the document, so undo can bring it back. */
export function deleteImage(doc: CanvasNotePayload, pageId: string, assetId: string): CanvasNotePayload {
  const page = doc.pages.find((p) => p.id === pageId);
  return page ? setPageMarkdown(doc, pageId, removeImage(page.markdown, assetId)) : doc;
}

export function setInsertDefault(
  doc: CanvasNotePayload,
  insertDefault: PageInsertPosition
): CanvasNotePayload {
  return { ...doc, insertDefault };
}

// ---------------------------------------------------------------------------------------------
// Input helpers, shared by the web canvas and the native surfaces.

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

/** Height of a page in page units: A4, or taller when its text runs past the bottom. */
export function pageHeightUnits(textHeightUnits: number): number {
  return Math.max(PAGE_HEIGHT, Math.ceil(textHeightUnits + PAGE_PADDING * 2));
}
