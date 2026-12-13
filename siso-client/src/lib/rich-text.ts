/**
 * Minimal rich text for notes, with no dependencies. Note content is stored as a small
 * Markdown subset so it round-trips as plain text through the API:
 *
 *   # Heading        ## Subheading        - bullet
 *   **bold**         *italic*
 */

export type Inline = { text: string; bold?: boolean; italic?: boolean };

export type Block =
  | { type: 'heading'; level: 1 | 2; inlines: Inline[] }
  | { type: 'bullet'; inlines: Inline[] }
  | { type: 'paragraph'; inlines: Inline[] }
  | { type: 'blank' };

const INLINE_PATTERN = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*)/;

export function parseInline(line: string): Inline[] {
  const inlines: Inline[] = [];
  for (const part of line.split(INLINE_PATTERN)) {
    if (!part) {
      continue;
    }
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      inlines.push({ text: part.slice(2, -2), bold: true });
    } else if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) {
      inlines.push({ text: part.slice(1, -1), italic: true });
    } else {
      inlines.push({ text: part });
    }
  }
  return inlines;
}

export function parseBlocks(source: string): Block[] {
  return source.split('\n').map((line): Block => {
    if (line.trim() === '') {
      return { type: 'blank' };
    }
    if (line.startsWith('## ')) {
      return { type: 'heading', level: 2, inlines: parseInline(line.slice(3)) };
    }
    if (line.startsWith('# ')) {
      return { type: 'heading', level: 1, inlines: parseInline(line.slice(2)) };
    }
    if (line.startsWith('- ')) {
      return { type: 'bullet', inlines: parseInline(line.slice(2)) };
    }
    return { type: 'paragraph', inlines: parseInline(line) };
  });
}

/** Strips formatting markers so a note preview reads as plain text. */
export function toPlainText(source: string): string {
  return parseBlocks(source)
    .filter((block) => block.type !== 'blank')
    .map((block) => ('inlines' in block ? block.inlines.map((i) => i.text).join('') : ''))
    .join(' ')
    .trim();
}

export type Selection = { start: number; end: number };
export type EditResult = { text: string; selection: Selection };

/** Wraps the selection in `marker` (`**` or `*`), or unwraps it if it is already wrapped. */
export function toggleInline(text: string, selection: Selection, marker: '**' | '*'): EditResult {
  const start = Math.min(selection.start, selection.end);
  const end = Math.max(selection.start, selection.end);
  const size = marker.length;
  const before = text.slice(start - size, start);
  const after = text.slice(end, end + size);

  // For `*`, a neighbouring `**` belongs to bold, so it is not an italic wrapper.
  const isDoubleNeighbour =
    marker === '*' && (text[start - 2] === '*' || text[end + 1] === '*');
  if (before === marker && after === marker && !isDoubleNeighbour) {
    return {
      text: text.slice(0, start - size) + text.slice(start, end) + text.slice(end + size),
      selection: { start: start - size, end: end - size },
    };
  }

  return {
    text: text.slice(0, start) + marker + text.slice(start, end) + marker + text.slice(end),
    selection: { start: start + size, end: end + size },
  };
}

function lineStartOf(text: string, index: number): number {
  return index <= 0 ? 0 : text.lastIndexOf('\n', index - 1) + 1;
}

function replacePrefix(
  text: string,
  selection: Selection,
  removePrefixes: string[],
  addPrefix: string
): EditResult {
  const lineStart = lineStartOf(text, selection.start);
  const line = text.slice(lineStart);
  const existing = removePrefixes.find((prefix) => line.startsWith(prefix)) ?? '';
  const delta = addPrefix.length - existing.length;

  return {
    text: text.slice(0, lineStart) + addPrefix + text.slice(lineStart + existing.length),
    selection: {
      start: Math.max(lineStart, selection.start + delta),
      end: Math.max(lineStart, selection.end + delta),
    },
  };
}

/** Cycles the current line: plain -> `# ` -> `## ` -> plain. */
export function cycleHeading(text: string, selection: Selection): EditResult {
  const lineStart = lineStartOf(text, selection.start);
  const line = text.slice(lineStart);
  const next = line.startsWith('## ') ? '' : line.startsWith('# ') ? '## ' : '# ';
  return replacePrefix(text, selection, ['## ', '# ', '- '], next);
}

/** Toggles a `- ` bullet on the current line. */
export function toggleBullet(text: string, selection: Selection): EditResult {
  const lineStart = lineStartOf(text, selection.start);
  const isBullet = text.slice(lineStart).startsWith('- ');
  return replacePrefix(text, selection, ['## ', '# ', '- '], isBullet ? '' : '- ');
}
