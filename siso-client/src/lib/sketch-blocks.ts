/**
 * Blocks inside the text flow: sketches (`![sketch](siso-ink://<id>)`) and photos
 * (`![photo](siso-asset://<id>)`). Each lives in a page's Markdown as a whole line, so the
 * text around them stays plain Markdown for the preview, the AI summary and export. The editor
 * cannot show an image block inside the text flow (its images are small inline glyphs), so a
 * page is split at those lines: every stretch of text is its own editor and every sketch line
 * is a live sketch view between them. The strokes themselves are stored once per note
 * (`inks` in `canvas-note.ts`), never in the Markdown.
 */

export type Segment =
  | { kind: 'text'; text: string }
  | { kind: 'sketch'; id: string }
  | { kind: 'image'; id: string };

export type BlockKind = 'sketch' | 'image';

const SKETCH_LINE = /^!\[sketch\]\(siso-ink:\/\/([A-Za-z0-9_-]{1,64})\)$/;
const IMAGE_LINE = /^!\[photo\]\(siso-asset:\/\/([A-Za-z0-9_-]{1,64})\)$/;

export function sketchLine(id: string): string {
  return `![sketch](siso-ink://${id})`;
}

export function imageLine(id: string): string {
  return `![photo](siso-asset://${id})`;
}

/**
 * Splits Markdown into text and sketch segments. They always alternate, starting and ending
 * with text (possibly empty), so there is always a place to type before, between and after
 * sketches. Blank lines around a sketch belong to the separator, not to the text.
 */
export function splitSegments(markdown: string): Segment[] {
  const segments: Segment[] = [];
  let lines: string[] = [];
  const flush = () => {
    segments.push({ kind: 'text', text: lines.join('\n').replace(/^\n+|\n+$/g, '') });
    lines = [];
  };
  for (const line of markdown.split('\n')) {
    const sketch = SKETCH_LINE.exec(line.trim());
    const image = sketch ? null : IMAGE_LINE.exec(line.trim());
    if (sketch || image) {
      flush();
      segments.push(sketch ? { kind: 'sketch', id: sketch[1] } : { kind: 'image', id: image![1] });
    } else {
      lines.push(line);
    }
  }
  flush();
  return segments;
}

/** The inverse of `splitSegments`: `splitSegments(joinSegments(s))` gives back `s`. */
export function joinSegments(segments: readonly Segment[]): string {
  return segments
    .map((segment) =>
      segment.kind === 'sketch'
        ? sketchLine(segment.id)
        : segment.kind === 'image'
          ? imageLine(segment.id)
          : segment.text
    )
    .join('\n\n');
}

/** Ids of the sketches a page's Markdown points at, in order. */
export function sketchIds(markdown: string): string[] {
  return splitSegments(markdown).flatMap((segment) => (segment.kind === 'sketch' ? [segment.id] : []));
}

/** Ids of the photos a page's Markdown points at, in order. */
export function imageIds(markdown: string): string[] {
  return splitSegments(markdown).flatMap((segment) => (segment.kind === 'image' ? [segment.id] : []));
}

/**
 * Markdown with a new block after text segment `textIndex` (0-based among the text segments),
 * followed by an empty text segment to keep typing in.
 */
function insertBlockAfterText(markdown: string, textIndex: number, block: Segment): string {
  const segments = splitSegments(markdown);
  let seen = -1;
  let at = segments.length - 1; // default: after the last text segment
  for (let i = 0; i < segments.length; i += 1) {
    if (segments[i].kind === 'text') {
      seen += 1;
      if (seen === textIndex) {
        at = i;
        break;
      }
    }
  }
  segments.splice(at + 1, 0, block, { kind: 'text', text: '' });
  return joinSegments(segments);
}

export function insertSketchAfterText(markdown: string, textIndex: number, id: string): string {
  return insertBlockAfterText(markdown, textIndex, { kind: 'sketch', id });
}

export function insertImageAfterText(markdown: string, textIndex: number, id: string): string {
  return insertBlockAfterText(markdown, textIndex, { kind: 'image', id });
}

function removeBlock(markdown: string, kind: BlockKind, id: string): string {
  const segments = splitSegments(markdown);
  const at = segments.findIndex((segment) => segment.kind === kind && segment.id === id);
  if (at < 0) {
    return markdown;
  }
  // Join the text on both sides of the block into one segment.
  const before = segments[at - 1];
  const after = segments[at + 1];
  const merged: Segment = {
    kind: 'text',
    text: [before?.kind === 'text' ? before.text : '', after?.kind === 'text' ? after.text : '']
      .filter((text) => text !== '')
      .join('\n\n'),
  };
  segments.splice(at - 1, 3, merged);
  return joinSegments(segments);
}

/** Markdown without the lines of this sketch. */
export function removeSketch(markdown: string, id: string): string {
  return removeBlock(markdown, 'sketch', id);
}

/** Markdown without the line of this photo. */
export function removeImage(markdown: string, id: string): string {
  return removeBlock(markdown, 'image', id);
}
