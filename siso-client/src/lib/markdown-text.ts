/**
 * Conversions between a note page's Markdown and plain text, with no dependencies.
 *
 * A canvas page stores its rich text as Markdown (`markdown`) and a plain-text mirror (`text`).
 * The mirror feeds the list preview, the AI summary, search, and apps that predate rich text,
 * which only know `text`. When such an app saves a page it drops `markdown`, and the next
 * newer app load rebuilds the page from `text` with `plainTextToMarkdown`, so words are never
 * lost (only formatting).
 */

/** Characters that can start Markdown syntax anywhere in a line. */
const INLINE_SPECIALS = /[\\`*_[\]<>~|]/g;
/** Markers that only mean something at the start of a line. */
const LINE_START = /^(\s{0,3})(#{1,6}(?=\s|$)|[-+](?=\s)|\d+(?=[.)]\s)|>)/;
/** `\` followed by one of these is an escape. */
const ESCAPED = /\\([\\`*_{}[\]()#+\-.!~<>|])/g;

/** Plain text to Markdown that renders as the same words: every marker is escaped. */
export function plainTextToMarkdown(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(INLINE_SPECIALS, '\\$&')
        .replace(LINE_START, (_match, indent: string, marker: string) =>
          // "1." becomes "1\." so it is not a list; the other markers get a backslash first.
          /^\d+$/.test(marker) ? `${indent}${marker}\\` : `${indent}\\${marker}`
        )
    )
    .join('\n');
}

// Escapes are swapped for private-use characters while the formatting is stripped, so an
// escaped `\*` is never mistaken for emphasis.
const PLACEHOLDER_BASE = 0xe000;

/** Markdown to the plain words, one line per line, with bullets kept as `- `. */
export function markdownToPlainText(markdown: string): string {
  return markdown
    .split('\n')
    .map((raw) => {
      let line = raw.replace(ESCAPED, (_m, char: string) =>
        String.fromCharCode(PLACEHOLDER_BASE + char.charCodeAt(0))
      );
      line = line
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images and sketch blocks
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links keep their text
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^\s{0,3}>\s?/, '')
        .replace(/^(\s*)[-*+]\s+(\[[ xX]\]\s+)?/, '$1- ')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/(\*|_)(.+?)\1/g, '$2')
        .replace(/~~(.+?)~~/g, '$1')
        .replace(/`([^`]*)`/g, '$1');
      return line.replace(/[\ue000-\ue07f]/g, (c) => String.fromCharCode(c.charCodeAt(0) - PLACEHOLDER_BASE));
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The note-list preview of a page: the plain text on one line. */
export function markdownPreview(markdown: string): string {
  return markdownToPlainText(markdown).replace(/\s+/g, ' ').trim();
}

/** For text an AI model may have written. Its images are dropped, because drawing one would call a web address. */
export function withoutImages(markdown: string): string {
  return markdown.replace(/!(?=\[)/g, '').replace(/<img\b[^>]*>/gi, '');
}
