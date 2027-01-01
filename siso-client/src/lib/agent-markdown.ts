/**
 * The light Markdown AI agents write in chat (docs/agents.md, "Formatting in replies"): bold,
 * italics, code, headings, bullets and links. The chat library draws text through matchers, so the
 * Markdown is swapped for private-use characters that `lib/message-links.ts` matches and styles.
 */
import { normalizeUrl } from '@/lib/links';

export const BOLD = { open: '\uE001', close: '\uE002' } as const;
export const CODE = { open: '\uE003', close: '\uE004' } as const;
export const ITALIC = { open: '\uE005', close: '\uE006' } as const;
/** `open` label `separator` url `close`. */
export const LINK = { open: '\uE007', separator: '\uE008', close: '\uE009' } as const;

const MARKS = /[\uE000-\uE00F]/g;
/** Stand-ins for text that is set aside, so its asterisks are left alone. */
const STASH_BASE = 0xe100;
const STASH_SIZE = 0x1700;
const STASHED = /[\uE100-\uF7FF]/g;
/** The library cuts longer texts into pieces, which could split a marked part in two. */
const MAX_MARKED_LENGTH = 4096;

export function withoutMarks(text: string): string {
  return text.replace(MARKS, '');
}

/**
 * Swaps the Markdown for marks. `keep` are phrases that become links of their own (titles of notes
 * and reminders): they stay unmarked, and bold around them is split.
 */
export function markAgentText(raw: string, keep: RegExp[] = []): string {
  const stash: string[] = [];
  const put = (value: string): string => {
    if (stash.length >= STASH_SIZE) return value;
    stash.push(value);
    return String.fromCharCode(STASH_BASE + stash.length - 1);
  };
  const restore = (text: string): string =>
    text.replace(STASHED, (char) => restore(stash[char.charCodeAt(0) - STASH_BASE] ?? ''));
  /** Marks `text`, but not the parts set aside. */
  const mark = (text: string, { open, close }: { open: string; close: string }): string =>
    text
      .split(/([\uE100-\uF7FF])/)
      .map((part) => (part.trim() === '' || /^[\uE100-\uF7FF]$/.test(part) ? part : open + part + close))
      .join('');

  let text = raw
    .replace(/[\uE000-\uF7FF]/g, '')
    .replace(/^[ \t]*```[^\n]*\n([\s\S]*?)\n?[ \t]*```[ \t]*$/gm, (_match, code: string) =>
      put(CODE.open + code + CODE.close)
    )
    .replace(/`([^`\n]+)`/g, (_match, code: string) => put(CODE.open + code + CODE.close))
    .replace(
      /\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g,
      (match, label: string, target: string) => {
        const url = normalizeUrl(target);
        return url
          ? put(LINK.open + label.replace(/\*\*/g, '') + LINK.separator + url + LINK.close)
          : match;
      }
    )
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>*]*[^\s<>*.,;:!?'")\]]/gi, put);
  for (const pattern of keep) {
    text = text.replace(pattern, put);
  }
  text = text
    .replace(
      /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*$/gm,
      (_match, heading: string) => `**${heading.replace(/\*\*/g, '')}**`
    )
    .replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• ')
    .replace(/\*{2,3}(?=\S)([^\n]*?[^\s*])\*{2,3}/g, (_match, bold: string) => mark(bold, BOLD))
    .replace(
      /(^|[^\w*])\*(?=[^\s*])([^*\n\uE000-\uE00F]*[^\s*\uE000-\uE00F])\*(?![\w*])/gm,
      (_match, before: string, italic: string) => before + mark(italic, ITALIC)
    );

  const marked = restore(text);
  return marked.length > MAX_MARKED_LENGTH ? plainFromMarks(marked) : marked;
}

function plainFromMarks(marked: string): string {
  return withoutMarks(marked.replace(/\uE008[^\uE009]*\uE009/g, ''));
}

/** An agent's message as plain words on one line, for previews. */
export function agentTextPreview(raw: string): string {
  return plainFromMarks(markAgentText(raw)).replace(/\s+/g, ' ').trim();
}
