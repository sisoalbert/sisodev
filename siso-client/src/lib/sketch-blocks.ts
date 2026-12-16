/**
 * Sketch blocks live in a page's Markdown as a whole line `![sketch](siso-ink://<id>)`, so the
 * text around them stays plain Markdown for the preview, the AI summary and export. The editor
 * cannot show an image block inside the text flow (its images are small inline glyphs), so a
 * page is split at those lines: every stretch of text is its own editor and every sketch line
 * is a live sketch view between them. The strokes themselves are stored once per note
 * (`inks` in `canvas-note.ts`), never in the Markdown.
 */

export type Segment = { kind: 'text'; text: string } | { kind: 'sketch'; id: string };

const SKETCH_LINE = /^!\[sketch\]\(siso-ink:\/\/([A-Za-z0-9_-]{1,64})\)$/;

export function sketchLine(id: string): string {
  return `![sketch](siso-ink://${id})`;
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
    const match = SKETCH_LINE.exec(line.trim());
    if (match) {
      flush();
      segments.push({ kind: 'sketch', id: match[1] });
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
    .map((segment) => (segment.kind === 'sketch' ? sketchLine(segment.id) : segment.text))
    .join('\n\n');
}

/** Ids of the sketches a page's Markdown points at, in order. */
export function sketchIds(markdown: string): string[] {
  return splitSegments(markdown).flatMap((segment) => (segment.kind === 'sketch' ? [segment.id] : []));
}

/**
 * Markdown with a new sketch after text segment `textIndex` (0-based among the text segments),
 * followed by an empty text segment to keep typing in.
 */
export function insertSketchAfterText(markdown: string, textIndex: number, id: string): string {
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
  segments.splice(at + 1, 0, { kind: 'sketch', id }, { kind: 'text', text: '' });
  return joinSegments(segments);
}

/** Markdown without the lines of this sketch. */
export function removeSketch(markdown: string, id: string): string {
  const segments = splitSegments(markdown);
  const at = segments.findIndex((segment) => segment.kind === 'sketch' && segment.id === id);
  if (at < 0) {
    return markdown;
  }
  // Join the text on both sides of the sketch into one segment.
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
