import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import {
  EnrichedMarkdownTextInput,
  type EnrichedMarkdownTextInputInstance,
  type MarkdownTextInputStyle,
  type StyleState,
} from 'react-native-enriched-markdown';

import { WebNoOutlineStyle } from '@/constants/theme';

export type PageEditorInstance = EnrichedMarkdownTextInputInstance;
export type { StyleState };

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
  const editor = useRef<PageEditorInstance>(null);
  const lastSeen = useRef(markdown);
  // The editor only reads its starting text at mount.
  const [initial] = useState(markdown);

  useEffect(() => {
    onReady?.(editor.current);
    return () => onReady?.(null);
    // Registers once per mount; `onReady` is stable for the life of a page card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
