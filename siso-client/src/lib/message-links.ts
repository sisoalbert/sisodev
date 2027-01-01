import type { IMessage, MessageTextProps } from '@kesha-antonov/react-native-chat';
import { type Href, router } from 'expo-router';
import { createElement } from 'react';
import { Linking, StyleSheet, Text, type TextStyle } from 'react-native';

import { Fonts } from '@/constants/theme';
import { BOLD, CODE, ITALIC, LINK, markAgentText, withoutMarks } from '@/lib/agent-markdown';
import type { MessageLink } from '@/lib/chat-api';
import { haptic } from '@/lib/haptics';

type TextProps = Partial<MessageTextProps<IMessage>>;
type Matcher = NonNullable<TextProps['matchers']>[number];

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
 * The title as a whole phrase. Agents change the case mid-sentence ("remind you to read a book"),
 * but a single word must match exactly: a note called "List" should not link every "list".
 */
function titlePattern(title: string): RegExp {
  const escaped = title.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return new RegExp(`${escaped}(?![\\p{L}\\p{N}])`, /\s/.test(title) ? 'giu' : 'gu');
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

const styles = StyleSheet.create({
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  code: { fontFamily: Fonts?.mono },
});

/** Draws a marked part in `style`; color and size come from the bubble's text around it. */
function styleMatcher({ open, close }: { open: string; close: string }, style: TextStyle): Matcher {
  return {
    // Any type but `url`, `email` and `phone`, which would replace the usual link detection.
    type: 'mention',
    pattern: new RegExp(`${open}[^${close}]*${close}`, 'g'),
    renderLink: (text, _url, index) =>
      createElement(Text, { key: `style-${index}`, style }, withoutMarks(text)),
  };
}

const MARKDOWN_MATCHERS: Matcher[] = [
  styleMatcher(BOLD, styles.bold),
  styleMatcher(ITALIC, styles.italic),
  styleMatcher(CODE, styles.code),
  {
    type: 'mention',
    pattern: new RegExp(`${LINK.open}[^${LINK.close}]*${LINK.close}`, 'g'),
    getLinkText: (text) => withoutMarks(text.split(LINK.separator)[0]),
    getLinkUrl: (text) => withoutMarks(text.split(LINK.separator)[1] ?? ''),
    // `markAgentText` only makes links of http(s), mailto and tel addresses.
    onPress: (url) => {
      haptic('tap');
      Linking.openURL(url).catch(() => haptic('error'));
    },
  },
];

/**
 * Text props for the chat library that draw an agent's light Markdown and turn the titles of notes
 * and reminders into links. The message itself keeps its text, so Copy and Share are unchanged.
 */
export function agentMessageTextProps(message: IMessage, links: MessageLink[] = []): TextProps {
  const titles = [...links]
    .filter((link) => linkHref(link))
    .sort((a, b) => b.title.length - a.title.length)
    .map((link) => titlePattern(link.title));
  return {
    currentMessage: { ...message, text: markAgentText(message.text, titles) },
    // Longest first, so "Trip plan" is not taken by a note called "Trip".
    matchers: [...links]
      .sort((a, b) => b.title.length - a.title.length)
      .flatMap((link): Matcher[] => {
        const href = linkHref(link);
        if (!href) return [];
        return [
          {
            type: 'mention',
            pattern: titlePattern(link.title),
            notPrecededBy: WORD_CHARACTER,
            onPress: () => {
              haptic('tap');
              router.push(href);
            },
          },
        ];
      })
      .concat(MARKDOWN_MATCHERS),
    linkProps: ({ type }) =>
      type === 'mention'
        ? // Holding opens the message menu; without this, letting go would open the link too.
          { accessibilityRole: 'link', onLongPress: () => {} }
        : undefined,
  };
}
