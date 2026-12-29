/**
 * Text that runs past the bottom of an A4 page continues on the next one.
 *
 * Breaks are part of the document, not of the screen: the device being typed on measures its
 * page, moves the lines that do not fit, and the result is saved. Other devices, whose fonts wrap
 * a little differently, never move text just by opening a note; there the page stretches by a
 * line instead. Text only breaks between lines of Markdown (a paragraph, a list item, a photo),
 * because the editor cannot say where a paragraph wraps.
 *
 * A page made this way has `continues: true`. Overflow is added to the top of such a page, but
 * never to a page the user made: that one gets a new continuation page in front of it.
 */

import {
  type CanvasNotePayload,
  createPage,
  MAX_PAGE_MARKDOWN_LENGTH,
  MAX_PAGES,
  type NotePage,
  PAGE_PADDING,
  PAGE_WIDTH,
  TEXT_FONT_SIZE,
  TEXT_LINE_HEIGHT,
} from '@/lib/canvas-note';
import { joinSegments, type Segment, splitSegments } from '@/lib/sketch-blocks';

/** Overflow smaller than this (page units) is rounding, not a line that does not fit. */
export const OVERFLOW_TOLERANCE = TEXT_LINE_HEIGHT / 4;

/** What the last text editor of a page holds right now, and its caret when it has the focus. */
export type TailEditor = {
  markdown: string;
  /** The same lines without formatting: line `n` here is line `n` of `markdown`. */
  text: string;
  caret: number | null;
};

/** Where to put the caret after an edit: a text editor of a page, and an offset in its text. */
export type CaretTarget = { pageId: string; textIndex: number; offset: number };

export type FlowResult = {
  doc: CanvasNotePayload;
  /** The page the lines went to. */
  targetId: string;
  /** What is left in the page's last text editor. */
  kept: string;
  /** Set when the caret was in the lines that moved. */
  caret: CaretTarget | null;
  /** Where a caret that was already on the target page is now that text was added above it. */
  shift: (caret: CaretTarget) => CaretTarget;
};

const HEADING = /^\s{0,3}(#{1,6})\s/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s/;
const HEADING_SCALE: Record<number, number> = { 1: 1.7, 2: 1.35, 3: 1.15 };
/** On the low side on purpose: too many lines guessed moves too little, and the next pass moves more. */
const CHARS_PER_LINE = Math.floor((PAGE_WIDTH - PAGE_PADDING * 2) / (TEXT_FONT_SIZE * 0.56));

function lineUnits(line: string): number {
  const scale = HEADING_SCALE[HEADING.exec(line)?.[1].length ?? 0] ?? 1;
  const rows = Math.max(1, Math.ceil((line.length * scale) / CHARS_PER_LINE));
  return rows * (TEXT_LINE_HEIGHT + TEXT_FONT_SIZE * (scale - 1));
}

/** A nested item with no parent above it would read as code, so its run moves out to the margin. */
function dedentLeadingList(lines: string[]): string[] {
  const indent = LIST_ITEM.exec(lines[0] ?? '')?.[1].length ?? 0;
  if (indent === 0) {
    return lines;
  }
  const end = lines.findIndex((line) => !LIST_ITEM.test(line));
  return lines.map((line, i) =>
    end < 0 || i < end ? line.slice(Math.min(indent, line.length - line.trimStart().length)) : line
  );
}

/** Joins the Markdown of two pages so the text between them is on consecutive lines. */
function joinPages(top: string, bottom: string): string {
  const first = splitSegments(top);
  const second = splitSegments(bottom);
  const last = first.pop();
  const next = second.shift();
  const text = [last, next]
    .flatMap((segment) => (segment?.kind === 'text' && segment.text !== '' ? [segment.text] : []))
    .join('\n');
  return joinSegments([...first, { kind: 'text', text }, ...second]);
}

function textCount(segments: readonly Segment[]): number {
  return segments.filter((segment) => segment.kind === 'text').length;
}

/**
 * Moves the end of a page that is `overflow` page units too tall to the next page. Returns
 * `null` when nothing can or should move: one paragraph fills the page, the note is full, or the
 * only thing that does not fit is an empty line.
 */
export function flowPage(
  doc: CanvasNotePayload,
  pageId: string,
  overflow: number,
  tail: TailEditor | null
): FlowResult | null {
  const index = doc.pages.findIndex((page) => page.id === pageId);
  const page = doc.pages[index];
  if (!page || overflow <= OVERFLOW_TOLERANCE) {
    return null;
  }
  const following: NotePage | undefined = doc.pages[index + 1];
  const next = following?.continues ? following : undefined;
  if (!next && doc.pages.length >= MAX_PAGES) {
    return null;
  }

  const segments = splitSegments(page.markdown);
  const last = segments[segments.length - 1];
  if (last.kind !== 'text') {
    return null;
  }
  // The editor also knows about empty lines at the end, which the document leaves out.
  const live = tail && tail.markdown.replace(/^\n+|\n+$/g, '') === last.text ? tail : null;
  const lines = (live?.markdown ?? last.text).split('\n');
  const caret = live?.caret ?? null;

  let keptSegments: Segment[];
  let moved: Segment[];
  let kept: string;
  let caretOffset: number | null = null;
  let movedLength = 0;

  if (lines.every((line) => line.trim() === '') && segments.length > 1) {
    // The page ends in a photo or a sketch, with an empty editor below it.
    if (caret !== null || overflow <= TEXT_LINE_HEIGHT + OVERFLOW_TOLERANCE) {
      return null;
    }
    keptSegments = segments.slice(0, -2);
    if (keptSegments.every((segment) => segment.kind === 'text' && segment.text === '')) {
      return null;
    }
    moved = [{ kind: 'text', text: '' }, segments[segments.length - 2], { kind: 'text', text: '' }];
    const above = keptSegments[keptSegments.length - 1];
    kept = above.kind === 'text' ? above.text : '';
  } else {
    let cut = lines.length;
    for (let height = 0; cut > 0 && height < overflow - OVERFLOW_TOLERANCE; cut -= 1) {
      height += lineUnits(lines[cut - 1]);
    }
    // A heading stays with the text under it.
    while (cut > 1 && HEADING.test(lines[cut - 1])) {
      cut -= 1;
    }
    // Something has to stay, or the text would move from page to page forever.
    const hasContentAbove = segments.length > 1;
    if (cut === 0 && !hasContentAbove) {
      cut = 1;
    }
    while (cut < lines.length && !hasContentAbove && lines.slice(0, cut).every((l) => l.trim() === '')) {
      cut += 1;
    }
    if (cut >= lines.length) {
      return null;
    }

    let from = cut;
    while (from < lines.length - 1 && lines[from].trim() === '') {
      from += 1; // Empty lines at a page break are not carried over.
    }
    const text = dedentLeadingList(lines.slice(from)).join('\n').replace(/\n+$/, '');
    if (text.trim() === '' && next) {
      // Only an empty line does not fit. Wait for its first letter: put above the text that is
      // already on the next page, an empty line would be lost and typing would run into that text.
      return null;
    }
    kept = lines.slice(0, cut).join('\n').replace(/\n+$/, '');
    keptSegments = [...segments.slice(0, -1), { kind: 'text', text: kept }];
    moved = [{ kind: 'text', text }];
    if (live) {
      const plain = live.text.split('\n');
      const start = (line: number) => plain.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0);
      // Counts the line break that joins the moved text to what was there.
      movedLength = text === '' ? 0 : live.text.replace(/\n+$/, '').length - start(from) + 1;
      if (caret !== null && caret >= start(cut)) {
        caretOffset = Math.max(0, caret - start(from));
      }
    }
  }

  const movedMarkdown = joinSegments(moved);
  const nextMarkdown = next ? joinPages(movedMarkdown, next.markdown) : movedMarkdown;
  if (nextMarkdown.length > MAX_PAGE_MARKDOWN_LENGTH) {
    return null;
  }
  const target: NotePage = next
    ? { ...next, markdown: nextMarkdown }
    : { ...createPage(nextMarkdown), continues: true };
  const pages = [...doc.pages];
  pages[index] = { ...page, markdown: joinSegments(keptSegments) };
  pages.splice(index + 1, next ? 1 : 0, target);
  return {
    doc: { ...doc, pages },
    targetId: target.id,
    kept,
    caret:
      caretOffset === null
        ? null
        : { pageId: target.id, textIndex: textCount(moved) - 1, offset: caretOffset },
    shift: (at) => ({
      ...at,
      textIndex: at.textIndex + textCount(moved) - 1,
      offset: at.textIndex === 0 ? at.offset + movedLength : at.offset,
    }),
  };
}

/**
 * Backspace at the very start of a continued page: its first line goes back to the end of the
 * page before it, as if there were no page break. `previousText` is the plain text of that page's
 * last editor, for the caret. Returns `null` when the page does not continue another one, or when
 * Backspace has a list or heading marker to remove first.
 */
export function joinWithPrevious(
  doc: CanvasNotePayload,
  pageId: string,
  previousText: string
): { doc: CanvasNotePayload; caret: CaretTarget } | null {
  const index = doc.pages.findIndex((page) => page.id === pageId);
  const page = doc.pages[index];
  const previous = doc.pages[index - 1];
  if (!page?.continues || !previous) {
    return null;
  }
  const segments = splitSegments(page.markdown);
  const first = segments[0].kind === 'text' ? segments[0].text : '';
  const [line, ...rest] = first.split('\n');
  if (HEADING.test(line) || LIST_ITEM.test(line)) {
    return null;
  }
  const above = splitSegments(previous.markdown);
  const last = above[above.length - 1];
  const lastText = last.kind === 'text' ? last.text : '';
  const previousMarkdown = joinSegments([...above.slice(0, -1), { kind: 'text', text: lastText + line }]);
  if (previousMarkdown.length > MAX_PAGE_MARKDOWN_LENGTH) {
    return null;
  }
  const remaining = joinSegments([{ kind: 'text', text: rest.join('\n').replace(/^\n+/, '') }, ...segments.slice(1)]);
  const pages = [...doc.pages];
  pages[index - 1] = { ...previous, markdown: previousMarkdown };
  if (remaining.trim() === '' && page.strokes.length === 0) {
    pages.splice(index, 1);
  } else {
    pages[index] = { ...page, markdown: remaining };
  }
  return {
    doc: { ...doc, pages },
    caret: { pageId: previous.id, textIndex: textCount(above) - 1, offset: previousText.length },
  };
}

/**
 * Puts continued pages back into the page they continue, ready to be split again to fit. A page
 * with ink keeps its text, so the ink stays next to it.
 */
export function joinContinuedPages(doc: CanvasNotePayload): CanvasNotePayload {
  const pages: NotePage[] = [];
  for (const page of doc.pages) {
    const previous = pages[pages.length - 1];
    if (page.continues && page.strokes.length === 0 && previous) {
      const markdown = joinPages(previous.markdown, page.markdown);
      if (markdown.length <= MAX_PAGE_MARKDOWN_LENGTH) {
        pages[pages.length - 1] = { ...previous, markdown };
        continue;
      }
    }
    pages.push(page);
  }
  return pages.length === doc.pages.length ? doc : { ...doc, pages };
}

/** Drops continued pages with nothing on them (left behind when their text was deleted). */
export function dropEmptyContinuedPages(doc: CanvasNotePayload): CanvasNotePayload {
  const pages = doc.pages.filter(
    (page) => !(page.continues && page.markdown.trim() === '' && page.strokes.length === 0)
  );
  return pages.length === doc.pages.length ? doc : { ...doc, pages };
}
