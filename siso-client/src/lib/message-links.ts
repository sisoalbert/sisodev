import type { IMessage, MessageTextProps } from '@kesha-antonov/react-native-chat';
import { type Href, router } from 'expo-router';

import type { MessageLink } from '@/lib/chat-api';
import { haptic } from '@/lib/haptics';

type TextProps = Partial<MessageTextProps<IMessage>>;

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

/** The screen a link opens, or `null` for a type this version of the app does not know. */
function linkHref({ type, id }: MessageLink): Href | null {
  switch (type) {
    case 'note':
      return { pathname: '/agents/note', params: { id } };
    case 'reminder':
      return { pathname: '/automations/[id]', params: { id } };
    default:
      return null;
  }
}

/**
 * The title as a whole phrase, with the `**` agents often put around it. Agents change the case
 * mid-sentence ("remind you to read a book"), but a single word must match exactly: a note called
 * "List" should not link every "list".
 */
function titlePattern(title: string): RegExp {
  const escaped = title.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return new RegExp(
    `(?:\\*\\*)?${escaped}(?![\\p{L}\\p{N}])(?:\\*\\*)?`,
    /\s/.test(title) ? 'giu' : 'gu'
  );
}

function mentions(text: string, title: string): boolean {
  return [...text.matchAll(titlePattern(title))].some(
    ({ index }) => index === 0 || !WORD_CHARACTER.test(text[index - 1])
  );
}

/** An agent's message, with the titles it links to but does not mention added below. */
export function withLinkTitles(text: string, links: MessageLink[] | undefined): string {
  const missing = (links ?? []).filter((link) => linkHref(link) && !mentions(text, link.title));
  return missing.length > 0 ? `${text}\n\n${missing.map((link) => link.title).join('\n')}` : text;
}

/** Text props for the chat library that turn the titles of notes and reminders into links. */
export function messageLinkTextProps(links: MessageLink[]): TextProps {
  return {
    // Longest first, so "Trip plan" is not taken by a note called "Trip".
    matchers: [...links]
      .sort((a, b) => b.title.length - a.title.length)
      .flatMap((link) => {
        const href = linkHref(link);
        if (!href) return [];
        return {
          // Any type but `url`, `email` and `phone`, which would replace the usual link detection.
          type: 'mention' as const,
          pattern: titlePattern(link.title),
          notPrecededBy: WORD_CHARACTER,
          getLinkText: (text: string) => text.replace(/^\*\*|\*\*$/g, ''),
          onPress: () => {
            haptic('tap');
            router.push(href);
          },
        };
      }),
    linkProps: ({ type }) =>
      type === 'mention'
        ? // Holding opens the message menu; without this, letting go would open the link too.
          { accessibilityRole: 'link', onLongPress: () => {} }
        : undefined,
  };
}
