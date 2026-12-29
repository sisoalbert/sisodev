import { EnrichedMarkdownText, type MarkdownStyle } from 'react-native-enriched-markdown';

import { URL_PATTERN } from '@/lib/links';
import { openLink } from '@/lib/open-link';

const LINK_COLOR = '#2563EB';

type Props = {
  markdown: string;
  fontSize: number;
  lineHeight: number;
  color: string;
  /** Space after each block. None by default, to match the editor. */
  blockGap?: number;
};

/** Heading sizes match the editor's (`headingStyle` in `rich-page-editor.tsx`). */
function styleFor(fontSize: number, lineHeight: number, color: string, blockGap: number): MarkdownStyle {
  const flush = { marginTop: 0, marginBottom: blockGap };
  return {
    paragraph: { fontSize, lineHeight, color, ...flush },
    h1: { fontSize: fontSize * 1.7, fontWeight: 'bold', color, ...flush },
    h2: { fontSize: fontSize * 1.35, fontWeight: 'bold', color, ...flush },
    h3: { fontSize: fontSize * 1.15, fontWeight: 'bold', color, ...flush },
    list: { fontSize, lineHeight, color, itemSpacing: 0, ...flush },
    link: { color: LINK_COLOR, underline: true },
  };
}

/**
 * A page's text in reading mode: the same Markdown the editor writes, drawn read-only, so
 * `[text](url)` links and bare URLs (`https://…`, `www.…`) are tappable. Only web, mail and
 * phone links open (`lib/links.ts`).
 */
export function ReadOnlyText({ markdown, fontSize, lineHeight, color, blockGap = 0 }: Props) {
  if (markdown.trim() === '') {
    return null;
  }
  return (
    <EnrichedMarkdownText
      markdown={markdown}
      markdownStyle={styleFor(fontSize, lineHeight, color, blockGap)}
      linkRecognition={{ text: URL_PATTERN }}
      onLinkPress={({ url }) => {
        openLink(url);
      }}
    />
  );
}
