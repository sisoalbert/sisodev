/**
 * Links in notes. A link is ordinary Markdown, `[text](url)`, so it survives in every client
 * and in the plain-text preview. Typed or pasted bare URLs (`https://…`, `www.…`) are not
 * stored as links; they are made tappable when drawn (read mode, and Cmd/Ctrl-click on web).
 * Only web, mail and phone links are ever opened, so a note can never run `javascript:` or
 * any other app-specific scheme.
 */
/** A bare URL inside plain text, without the punctuation that usually ends a sentence. */
export const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>]*[^\s<>.,;:!?'")\]]/i;
const URL_PATTERN_GLOBAL = new RegExp(URL_PATTERN.source, 'gi');

const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const EMAIL = /^[^\s@/]+@[^\s@/]+\.[^\s@/]{2,}$/;
const HOST_LIKE = /^[^\s/@:]+\.[^\s/@:]{2,}(?:[/?#]\S*)?$/;

/**
 * Turns what a person typed into a link target, or `null` when it is not one. "example.com"
 * becomes `https://example.com`, an email address becomes `mailto:`, and any scheme other than
 * http(s), mailto and tel is refused.
 */
export function normalizeUrl(raw: string): string | null {
  const text = raw.trim();
  if (text === '' || /\s/.test(text)) {
    return null;
  }
  const scheme = SCHEME.exec(text);
  if (scheme) {
    return SAFE_SCHEMES.has(scheme[1].toLowerCase()) ? text : null;
  }
  if (EMAIL.test(text)) {
    return `mailto:${text}`;
  }
  if (HOST_LIKE.test(text)) {
    return `https://${text}`;
  }
  return null;
}

/** Link text safe inside `[...]`. */
export function escapeLinkText(text: string): string {
  return text.replace(/[\\[\]]/g, '\\$&');
}

/** A destination safe inside `(...)`: parentheses are percent-encoded. */
export function encodeDestination(url: string): string {
  return url.replace(/\(/g, '%28').replace(/\)/g, '%29');
}

export function markdownLink(text: string, url: string): string {
  return `[${escapeLinkText(text)}](${encodeDestination(url)})`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `[text](url)` for a given url, tolerant of the encoded and the raw form of the url. */
function linkPattern(url: string): RegExp {
  const forms = [...new Set([url, encodeDestination(url)])].map(escapeRegExp).join('|');
  return new RegExp(`\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(<?(?:${forms})>?\\)`);
}

/** The text of the first link in `markdown` that points at `url`, or `null`. */
export function linkTextFor(markdown: string, url: string): string | null {
  const match = linkPattern(url).exec(markdown);
  return match ? match[1].replace(/\\([\\[\]])/g, '$1') : null;
}

/** Markdown with the first link to `oldUrl` pointed at `newUrl` instead. */
export function replaceLinkDestination(markdown: string, oldUrl: string, newUrl: string): string {
  return markdown.replace(linkPattern(oldUrl), (_match, text: string) => `[${text}](${encodeDestination(newUrl)})`);
}

/** Markdown with the first link to `url` replaced by its text. */
export function unlinkInMarkdown(markdown: string, url: string): string {
  return markdown.replace(linkPattern(url), (_match, text: string) => text);
}

/** The bare URL in `text` that covers character `offset`, or `null`. */
export function urlAtOffset(text: string, offset: number): string | null {
  for (const match of text.matchAll(URL_PATTERN_GLOBAL)) {
    const start = match.index ?? 0;
    if (offset >= start && offset <= start + match[0].length) {
      return match[0];
    }
  }
  return null;
}
