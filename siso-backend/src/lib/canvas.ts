/**
 * Server-side checks for canvas note documents (see docs/notes.md, "Canvas format"). The server
 * never renders strokes; this only keeps stored documents well formed and bounded for every
 * client that reads them, and extracts the pages' typed text for the list preview.
 *
 * - `canvas_v1`: points are JSON `[x, y, pressure]` arrays; one kind of pen.
 * - `canvas_v2`: each stroke has a pen `tool` and optional `shape`, and its points are one
 *   base64-VLQ string of delta-encoded integers (`siso-client/src/lib/ink-encoding.ts`).
 *   A page's `text` is always the plain text. Newer clients also store the rich text of the
 *   page as `markdown`; `text` then stays as its plain mirror, so older apps still show the words
 *   (without formatting) and the list preview never has to parse Markdown.
 *   Sketch blocks are stored once per note in `inks` (id → `{ id, height, strokes }`), and a
 *   page's Markdown points at one with a whole line `![sketch](siso-ink://<id>)`.
 *   Photos are listed once per note in `assets` (id → `{ id, kind, mime, bytes, width, height }`);
 *   the bytes are in R2 (`routes/note-assets.ts`) and a page points at one with a whole line
 *   `![photo](siso-asset://<id>)`.
 */

export type CanvasFormat = "canvas_v1" | "canvas_v2";

export const MAX_CANVAS_PAGES = 100;
export const MAX_CANVAS_PAGE_TEXT_LENGTH = 10_000;
/** Markdown carries formatting markers on top of the plain text, so it gets more room. */
export const MAX_CANVAS_PAGE_MARKDOWN_LENGTH = 20_000;
export const MAX_CANVAS_STROKES_PER_PAGE = 5_000;
export const MAX_CANVAS_POINTS_PER_STROKE = 5_000;
/** Sketch blocks (`inks` in canvas_v2): a drawing box inside a page's text flow. */
export const MAX_CANVAS_INK_BLOCKS = 100;
export const MIN_CANVAS_INK_HEIGHT = 120;
export const MAX_CANVAS_INK_HEIGHT = 6_000;
/** Photos (`assets` in canvas_v2): one entry per image, bytes live in the private R2 bucket. */
export const MAX_CANVAS_ASSETS = 100;
export const MAX_ASSET_BYTES = 6 * 1024 * 1024;
export const MAX_ASSET_DIMENSION = 12_000;
export const ASSET_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
/** Client-generated asset ids: random, URL-safe, long enough not to collide. */
export const ASSET_ID_REGEX = /^[A-Za-z0-9_-]{16,64}$/;
/** Page units: a page is 1000 wide; a long page can be several A4 heights. */
const MAX_COORDINATE = 1_000_000;

const PEN_TOOLS = new Set(["pen", "fountain", "pencil", "highlighter"]);
const SHAPES = new Set(["line", "rectangle", "ellipse", "triangle"]);
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;
const CANVAS_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

const VLQ_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VLQ_VALUES = new Map([...VLQ_ALPHABET].map((char, index) => [char, index]));

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Decodes a base64 VLQ string into integers; `null` when it is not well formed. */
export function decodeVlq(text: string): number[] | null {
  const values: number[] = [];
  let value = 0;
  let shift = 0;
  for (const char of text) {
    const digit = VLQ_VALUES.get(char);
    if (digit === undefined || shift > 25) {
      return null;
    }
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    values.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return shift === 0 ? values : null;
}

/** Number of points in a `canvas_v2` point string, or an error. */
function checkEncodedPoints(points: string): number | string {
  // Each point needs at least 3 characters; reject absurd strings before decoding them.
  if (points.length === 0 || points.length > MAX_CANVAS_POINTS_PER_STROKE * 3 * 7) {
    return `a stroke has 1 to ${MAX_CANVAS_POINTS_PER_STROKE} points`;
  }
  const values = decodeVlq(points);
  if (!values || values.length === 0 || values.length % 3 !== 0) {
    return "points must be an encoded list of [x, y, pressure]";
  }
  const count = values.length / 3;
  if (count > MAX_CANVAS_POINTS_PER_STROKE) {
    return `a stroke has 1 to ${MAX_CANVAS_POINTS_PER_STROKE} points`;
  }
  let x = 0;
  let y = 0;
  let p = 0;
  for (let i = 0; i < values.length; i += 3) {
    x += values[i];
    y += values[i + 1];
    p += values[i + 2];
    if (Math.abs(x) > MAX_COORDINATE || Math.abs(y) > MAX_COORDINATE || p < 0 || p > 100) {
      return "points are out of range";
    }
  }
  return count;
}

function checkLegacyPoints(points: unknown): string | null {
  if (!Array.isArray(points) || points.length === 0 || points.length > MAX_CANVAS_POINTS_PER_STROKE) {
    return `a stroke has 1 to ${MAX_CANVAS_POINTS_PER_STROKE} points`;
  }
  for (const point of points as unknown[]) {
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      !isFiniteNumber(point[0]) ||
      !isFiniteNumber(point[1]) ||
      !isFiniteNumber(point[2])
    ) {
      return "points must be [x, y, pressure] numbers";
    }
  }
  return null;
}

/** Checks one stroke of a page or a sketch block; returns an error message or `null`. */
function checkStroke(stroke: unknown, version: 1 | 2): string | null {
  if (typeof stroke !== "object" || stroke === null || Array.isArray(stroke)) {
    return "each stroke must be an object";
  }
  const { id: strokeId, color, width, points, tool, shape } = stroke as Record<string, unknown>;
  if (typeof strokeId !== "string" || !CANVAS_ID_REGEX.test(strokeId)) {
    return "each stroke needs an id";
  }
  if (typeof color !== "string" || !HEX_COLOR_REGEX.test(color)) {
    return "stroke color must be #RRGGBB";
  }
  if (!isFiniteNumber(width) || width <= 0 || width > 100) {
    return "stroke width must be between 0 and 100";
  }
  if (version === 1) {
    return checkLegacyPoints(points);
  }
  if (typeof tool !== "string" || !PEN_TOOLS.has(tool)) {
    return "stroke tool must be pen, fountain, pencil or highlighter";
  }
  if (shape !== undefined && (typeof shape !== "string" || !SHAPES.has(shape))) {
    return "stroke shape must be line, rectangle, ellipse or triangle";
  }
  if (typeof points !== "string") {
    return "points must be an encoded string";
  }
  const checked = checkEncodedPoints(points);
  return typeof checked === "string" ? checked : null;
}

/** Checks the `inks` map of a canvas_v2 document; returns an error message or `null`. */
function checkInks(inks: unknown): string | null {
  if (inks === undefined) {
    return null;
  }
  if (typeof inks !== "object" || inks === null || Array.isArray(inks)) {
    return "inks must be an object";
  }
  const entries = Object.entries(inks as Record<string, unknown>);
  if (entries.length > MAX_CANVAS_INK_BLOCKS) {
    return `at most ${MAX_CANVAS_INK_BLOCKS} sketch blocks`;
  }
  for (const [key, block] of entries) {
    if (typeof block !== "object" || block === null || Array.isArray(block)) {
      return "each sketch block must be an object";
    }
    const { id, height, strokes } = block as Record<string, unknown>;
    if (typeof id !== "string" || !CANVAS_ID_REGEX.test(id) || id !== key) {
      return "each sketch block needs an id that matches its key";
    }
    if (!isFiniteNumber(height) || height < MIN_CANVAS_INK_HEIGHT || height > MAX_CANVAS_INK_HEIGHT) {
      return `sketch height must be between ${MIN_CANVAS_INK_HEIGHT} and ${MAX_CANVAS_INK_HEIGHT}`;
    }
    if (!Array.isArray(strokes) || strokes.length > MAX_CANVAS_STROKES_PER_PAGE) {
      return `each sketch holds at most ${MAX_CANVAS_STROKES_PER_PAGE} strokes`;
    }
    for (const stroke of strokes as unknown[]) {
      const error = checkStroke(stroke, 2);
      if (error) {
        return error;
      }
    }
  }
  return null;
}

/** Checks the `assets` map of a canvas_v2 document; returns an error message or `null`. */
function checkAssets(assets: unknown): string | null {
  if (assets === undefined) {
    return null;
  }
  if (typeof assets !== "object" || assets === null || Array.isArray(assets)) {
    return "assets must be an object";
  }
  const entries = Object.entries(assets as Record<string, unknown>);
  if (entries.length > MAX_CANVAS_ASSETS) {
    return `at most ${MAX_CANVAS_ASSETS} images`;
  }
  for (const [key, asset] of entries) {
    if (typeof asset !== "object" || asset === null || Array.isArray(asset)) {
      return "each image must be an object";
    }
    const { id, kind, mime, bytes, width, height } = asset as Record<string, unknown>;
    if (typeof id !== "string" || !ASSET_ID_REGEX.test(id) || id !== key) {
      return "each image needs an id that matches its key";
    }
    if (kind !== "image" || typeof mime !== "string" || !ASSET_MIME_TYPES.has(mime)) {
      return "an image must be a JPEG, PNG or WebP";
    }
    if (!isFiniteNumber(bytes) || bytes < 1 || bytes > MAX_ASSET_BYTES) {
      return `an image is at most ${MAX_ASSET_BYTES} bytes`;
    }
    for (const side of [width, height]) {
      if (!isFiniteNumber(side) || side < 1 || side > MAX_ASSET_DIMENSION) {
        return `an image side must be between 1 and ${MAX_ASSET_DIMENSION} pixels`;
      }
    }
  }
  return null;
}

/**
 * Checks the shape of a canvas document stored as `format` and returns the plain text of its
 * pages for the list preview.
 */
export function validateCanvasContent(
  content: string,
  format: CanvasFormat,
  previewLength: number
): { ok: true; preview: string; assetIds: string[] } | { ok: false; error: string } {
  const invalid = (detail: string) => ({ ok: false as const, error: `Invalid canvas note: ${detail}` });
  const version = format === "canvas_v2" ? 2 : 1;

  let doc: unknown;
  try {
    doc = JSON.parse(content);
  } catch {
    return invalid("content is not JSON");
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    return invalid("expected an object");
  }
  const record = doc as Record<string, unknown>;
  if (record.version !== version) {
    return invalid(`version must be ${version} for ${format}`);
  }
  if (record.insertDefault !== "top" && record.insertDefault !== "bottom") {
    return invalid("insertDefault must be 'top' or 'bottom'");
  }
  if (!Array.isArray(record.pages) || record.pages.length === 0) {
    return invalid("pages must be a non-empty array");
  }
  if (record.pages.length > MAX_CANVAS_PAGES) {
    return invalid(`at most ${MAX_CANVAS_PAGES} pages`);
  }

  if (version === 1 && (record.inks !== undefined || record.assets !== undefined)) {
    return invalid("canvas_v1 has no sketch blocks or images");
  }
  const assetsError = checkAssets(record.assets);
  if (assetsError) {
    return invalid(assetsError);
  }
  const inksError = checkInks(record.inks);
  if (inksError) {
    return invalid(inksError);
  }

  const texts: string[] = [];
  const pageIds = new Set<string>();
  for (const page of record.pages as unknown[]) {
    if (typeof page !== "object" || page === null || Array.isArray(page)) {
      return invalid("each page must be an object");
    }
    const { id, text, markdown, strokes } = page as Record<string, unknown>;
    if (typeof id !== "string" || !CANVAS_ID_REGEX.test(id) || pageIds.has(id)) {
      return invalid("each page needs a unique id");
    }
    pageIds.add(id);
    if (typeof text !== "string" || text.length > MAX_CANVAS_PAGE_TEXT_LENGTH) {
      return invalid(`page text must be a string of at most ${MAX_CANVAS_PAGE_TEXT_LENGTH} characters`);
    }
    if (
      markdown !== undefined &&
      (version === 1 || typeof markdown !== "string" || markdown.length > MAX_CANVAS_PAGE_MARKDOWN_LENGTH)
    ) {
      return invalid(
        `page markdown must be a string of at most ${MAX_CANVAS_PAGE_MARKDOWN_LENGTH} characters (canvas_v2 only)`
      );
    }
    if (!Array.isArray(strokes) || strokes.length > MAX_CANVAS_STROKES_PER_PAGE) {
      return invalid(`each page holds at most ${MAX_CANVAS_STROKES_PER_PAGE} strokes`);
    }
    for (const stroke of strokes as unknown[]) {
      const error = checkStroke(stroke, version);
      if (error) {
        return invalid(error);
      }
    }
    if (text.trim() !== "") {
      texts.push(text.trim());
    }
  }

  return {
    ok: true,
    preview: texts.join("\n").slice(0, previewLength),
    assetIds: record.assets ? Object.keys(record.assets as Record<string, unknown>) : [],
  };
}
