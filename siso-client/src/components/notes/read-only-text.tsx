import { EnrichedMarkdownText, type MarkdownStyle, type Md4cFlags } from 'react-native-enriched-markdown';

import { URL_PATTERN } from '@/lib/links';
import { openLink } from '@/lib/open-link';

const LINK_COLOR = '#2563EB';

/**
 * Reads Markdown the way the editor does: `~~text~~` is struck through, `_text_` is underlined,
 * `$` is just a dollar sign, and every line break and blank line is kept, so text stays where it
 * was typed and lines up with the page's ink.
 */
const EDITOR_FLAGS: Md4cFlags = {
  strikethrough: true,
  underline: true,
  latexMath: false,
  hardSoftBreaks: true,
  preserveBlankLines: true,
};

/** Ordinary Markdown (agent notes): blank lines only separate blocks, and `_text_` is italic. */
const DOCUMENT_FLAGS: Md4cFlags = { strikethrough: true };

type Props = {
  markdown: string;
  fontSize: number;
  lineHeight: number;
  color: string;
  /** `editor` (default) matches the note editor line for line; `document` is ordinary Markdown. */
  variant?: 'editor' | 'document';
  /** Space after each block. None by default, to match the editor. */
  blockGap?: number;
  /** For dark backgrounds, where the default blue is hard to read. */
  linkColor?: string;
};

/**
 * The editor's fixed list geometry (`react-native-enriched-markdown` 1.2.0): text starts 18 points
 * in per level. The reader adds a marker column and a gap, so split the 18 between them. Numbered
 * items still sit a little further in on phones, where the reader reserves room for two digits.
 */
const LIST_INDENT = 18;
const LIST_GAP = 7;

/** Matches the editor's sizes and line heights (`headingStyle` in `rich-page-editor.tsx`). */
function styleFor(fontSize: number, lineHeight: number, color: string, blockGap: number, linkColor: string): MarkdownStyle {
  const flush = { marginTop: 0, marginBottom: blockGap };
  const heading = (scale: number) => ({
    fontSize: fontSize * scale,
    // The editor gives a heading the same extra leading as body text.
    lineHeight: fontSize * scale + (lineHeight - fontSize),
    fontWeight: 'bold' as const,
    color,
    ...flush,
  });
  return {
    paragraph: { fontSize, lineHeight, color, ...flush },
    h1: heading(1.7),
    h2: heading(1.35),
    h3: heading(1.15),
    list: {
      fontSize,
      lineHeight,
      color,
      itemSpacing: 0,
      bulletColor: color,
      bulletSize: Math.max(4, fontSize * 0.3),
      markerColor: color,
      markerFontWeight: 'normal',
      markerMinWidth: LIST_INDENT - LIST_GAP,
      gapWidth: LIST_GAP,
      marginLeft: LIST_INDENT,
      ...flush,
    },
    link: { color: linkColor, underline: true },
    strikethrough: { color },
  };
}

/**
 * A page's text in reading mode: the same Markdown the editor writes, drawn read-only, so
 * `[text](url)` links and bare URLs (`https://…`, `www.…`) are tappable. Only web, mail and
 * phone links open (`lib/links.ts`).
 */
export function ReadOnlyText({
  markdown,
  fontSize,
  lineHeight,
  color,
  variant = 'editor',
  blockGap = 0,
  linkColor = LINK_COLOR,
}: Props) {
  if (markdown.trim() === '') {
    return null;
  }
  return (
    <EnrichedMarkdownText
      markdown={markdown}
      markdownStyle={styleFor(fontSize, lineHeight, color, blockGap, linkColor)}
      md4cFlags={variant === 'editor' ? EDITOR_FLAGS : DOCUMENT_FLAGS}
      linkRecognition={{ text: URL_PATTERN }}
      onLinkPress={({ url }) => {
        openLink(url);
      }}
    />
  );
}
