import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import {
  EnrichedMarkdownTextInput,
  type EnrichedMarkdownTextInputInstance,
  type MarkdownTextInputStyle,
  type StyleState,
} from 'react-native-enriched-markdown';

import { WebNoOutlineStyle } from '@/constants/theme';
import { markdownLink, replaceLinkDestination, unlinkInMarkdown } from '@/lib/links';
import { markdownToPlainText } from '@/lib/markdown-text';
import { installModifierLinkClick } from '@/lib/web-link-click';

/**
 * What a new link needs. `wrapSelection` says the link goes over the selected text (decided when
 * the card opened, since the card takes the focus and the browser forgets its selection); `text`
 * is what to show, the selected text itself or text typed on the card.
 */
export type LinkRequest = { text: string; url: string; wrapSelection: boolean };

/** The editor plus the link actions, which work the same way on every platform. */
export type PageEditorInstance = EnrichedMarkdownTextInputInstance & {
  /**
   * What is selected right now. `text` is best effort (empty when it cannot be read); only
   * `hasSelection` decides whether a new link wraps the selection or inserts its own text.
   */
  selection: () => { hasSelection: boolean; text: string };
  /** Turns the selection into a link, or inserts `text` as a link at the caret. */
  applyLink: (link: LinkRequest) => Promise<void>;
  /** Points the link at the caret at a new target. */
  editLink: (oldUrl: string, newUrl: string) => Promise<void>;
  /** Removes the link at the caret, keeping its text. */
  unlink: (oldUrl: string) => Promise<void>;
};
export type { StyleState };

const LINK_COLOR = '#2563EB';

type Props = {
  markdown: string;
  /** Called with the page's Markdown after each edit made in the editor. */
  onChangeMarkdown: (markdown: string) => void;
  onChangeState?: (state: StyleState) => void;
  onFocus?: () => void;
  editable: boolean;
  placeholder?: string;
  /** Registers the editor so the toolbar can drive it; called with `null` on unmount. */
  onReady?: (editor: PageEditorInstance | null) => void;
  fontSize: number;
  lineHeight: number;
  color: string;
  style?: object;
};

/** Heading sizes as multiples of the body size, so headings scale with the page like text. */
function headingStyle(fontSize: number, color: string): MarkdownTextInputStyle {
  return {
    h1: { fontSize: fontSize * 1.7, fontWeight: 'bold', color },
    h2: { fontSize: fontSize * 1.35, fontWeight: 'bold', color },
    h3: { fontSize: fontSize * 1.15, fontWeight: 'bold', color },
    list: { itemSpacing: 0 },
    link: { color: LINK_COLOR, underline: true },
  };
}

/**
 * The rich text layer of one page. `EnrichedMarkdownTextInput` keeps its own text (it only
 * takes a `defaultValue` at mount), so edits flow out through `onChangeMarkdown`, and changes
 * that come from elsewhere (undo, redo, handwriting converted to text) are pushed in with
 * `setValue`. `lastSeen` is the Markdown the editor and the document agree on; a mismatch
 * means the document changed behind the editor's back.
 */
export function RichPageEditor({
  markdown,
  onChangeMarkdown,
  onChangeState,
  onFocus,
  editable,
  placeholder,
  onReady,
  fontSize,
  lineHeight,
  color,
  style,
}: Props) {
  const editor = useRef<EnrichedMarkdownTextInputInstance>(null);
  const lastSeen = useRef(markdown);
  // The editor reports its text only after edits, so start from the Markdown it was given.
  const plainText = useRef(markdownToPlainText(markdown));
  const selection = useRef({ start: 0, end: 0 });
  const latestOnChange = useRef(onChangeMarkdown);
  useEffect(() => {
    latestOnChange.current = onChangeMarkdown;
  });
  // The editor only reads its starting text at mount.
  const [initial] = useState(markdown);

  useEffect(() => {
    const base = editor.current;
    if (!base) {
      return;
    }
    /** Writes Markdown computed here into the editor and the document. */
    const commit = (next: string) => {
      lastSeen.current = next;
      base.setValue(next);
      latestOnChange.current(next);
      base.focus();
    };
    const native = Platform.OS !== 'web';
    const currentSelection = () => {
      if (native) {
        const { start, end } = selection.current;
        return { hasSelection: end > start, text: plainText.current.slice(start, end) };
      }
      // On web the browser knows the selection, whatever the editor has been told.
      const range = window.getSelection();
      const inEditor = range?.anchorNode?.parentElement?.closest('.enrm-input') != null;
      return { hasSelection: inEditor && !range.isCollapsed, text: inEditor ? range.toString() : '' };
    };
    onReady?.({
      ...base,
      selection: currentSelection,
      applyLink: async ({ text, url, wrapSelection }) => {
        base.focus();
        if (native) {
          // The native editor links the selection, or inserts new linked text at the caret.
          if (wrapSelection) {
            base.setLink(url);
          } else {
            base.insertLink(text, url);
          }
          return;
        }
        // The web editor has no link commands. Put a marker where the text goes (it replaces
        // the selection), then swap the marker for the Markdown link.
        const marker = `\uE010${Math.random().toString(36).slice(2, 8)}\uE011`;
        base.insertText(marker);
        const current = await base.getMarkdown();
        if (current.includes(marker)) {
          commit(current.replace(marker, markdownLink(text, url)));
        }
      },
      editLink: async (oldUrl, newUrl) => {
        base.focus();
        if (native) {
          base.setLink(newUrl);
          return;
        }
        commit(replaceLinkDestination(await base.getMarkdown(), oldUrl, newUrl));
      },
      unlink: async (oldUrl) => {
        base.focus();
        if (native) {
          base.removeLink();
          return;
        }
        commit(unlinkInMarkdown(await base.getMarkdown(), oldUrl));
      },
    });
    return () => onReady?.(null);
    // Registers once per mount; `onReady` is stable for the life of a page card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cmd/Ctrl-click opens a link (web only; a plain click just places the caret).
  useEffect(() => (Platform.OS === 'web' ? installModifierLinkClick() : undefined), []);

  useEffect(() => {
    if (markdown !== lastSeen.current) {
      lastSeen.current = markdown;
      editor.current?.setValue(markdown);
    }
  }, [markdown]);

  return (
    <EnrichedMarkdownTextInput
      ref={editor}
      defaultValue={initial}
      editable={editable}
      multiline
      scrollEnabled={false}
      placeholder={placeholder}
      placeholderTextColor="#9E9E9E"
      markdownStyle={headingStyle(fontSize, color)}
      onChangeMarkdown={(next) => {
        lastSeen.current = next;
        onChangeMarkdown(next);
      }}
      onChangeText={(text) => {
        plainText.current = text;
      }}
      onChangeSelection={(next) => {
        selection.current = next;
      }}
      onChangeState={onChangeState}
      onFocus={onFocus}
      // One plain object: the web editor hands `style` to a DOM node, which cannot take an array,
      // and CSS reads a bare `lineHeight` number as a multiple of the font size, so give it px.
      style={{
        fontSize,
        lineHeight: Platform.OS === 'web' ? (`${lineHeight}px` as unknown as number) : lineHeight,
        color,
        padding: 0,
        ...(Platform.OS === 'web' ? WebNoOutlineStyle : null),
        ...style,
      }}
    />
  );
}
