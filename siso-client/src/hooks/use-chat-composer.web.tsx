import {
  type ChatProps,
  Composer,
  type ComposerProps,
  EmojiGrid,
  type IMessage,
} from '@kesha-antonov/react-native-chat';
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TextInputKeyPressEvent } from 'react-native';

export type ChatComposerProps = Pick<
  Partial<ChatProps<IMessage>>,
  'emojiKeyboard' | 'renderComposer' | 'textInputProps'
>;

type EmojiPanelProps = {
  closeRef: RefObject<(() => void) | null>;
  onSelect: (emoji: string) => void;
  onBackspace: () => void;
  onClose: () => void;
  bottomInset: number;
};

/**
 * The library's emoji grid, sharing its close function through `closeRef` while mounted. The grid
 * keeps its search open when the panel closes, so closing from search starts a fresh grid.
 */
function EmojiPanel({ closeRef, onSelect, onBackspace, onClose, bottomInset }: EmojiPanelProps) {
  const [gridKey, setGridKey] = useState(0);
  const isSearchingRef = useRef(false);

  useEffect(() => {
    closeRef.current = () => {
      onClose();
      if (isSearchingRef.current) {
        isSearchingRef.current = false;
        setGridKey((key) => key + 1);
      }
    };
    return () => {
      closeRef.current = null;
    };
  }, [closeRef, onClose]);

  return (
    <EmojiGrid
      key={gridKey}
      variant="keyboard"
      onSelect={onSelect}
      onBackspace={onBackspace}
      onSearchModeChange={(isSearching) => {
        isSearchingRef.current = isSearching;
      }}
      bottomInset={bottomInset}
    />
  );
}

/** On a touch keyboard there is no Shift+Enter, so Enter keeps adding a line there. */
function isTouchDevice(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}

/** Makes the box as tall as its text; the minimum and maximum heights are in its style. */
function fitToText(input: unknown): void {
  if (input instanceof HTMLTextAreaElement) {
    // Collapsed first, so it also shrinks.
    input.style.height = '0px';
    input.style.height = `${input.scrollHeight}px`;
  }
}

/**
 * The library's message box with web behaviour: one line tall (a browser textarea starts at two,
 * which left the text above the buttons), growing with its text up to the theme's maximum height,
 * and Enter sends while Shift+Enter adds a line.
 */
function WebComposer(props: ComposerProps) {
  const { text = '', textInputProps, isTextOptional, onSend } = props;
  const inputRef = (textInputProps as { ref?: RefObject<unknown> } | undefined)?.ref;

  useLayoutEffect(() => {
    const fit = () => fitToText(inputRef?.current);
    fit();
    // A new width wraps the text differently.
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [inputRef, text]);

  const handleKeyPress = (event: TextInputKeyPressEvent) => {
    textInputProps?.onKeyPress?.(event);
    // On web this is the browser's keydown event.
    const key = event.nativeEvent as unknown as KeyboardEvent;
    // While composing (e.g. Japanese input) Enter picks a word; 229 is Safari's sign of that.
    const isComposing = key.isComposing || key.keyCode === 229;
    if (key.key !== 'Enter' || key.shiftKey || isComposing || isTouchDevice()) {
      return;
    }
    event.preventDefault();
    const trimmed = text.trim();
    if (trimmed || isTextOptional) {
      onSend?.({ text: trimmed }, true);
    }
  };

  return (
    <Composer
      {...props}
      textInputProps={{ ...textInputProps, rows: 1, onKeyPress: handleKeyPress }}
    />
  );
}

/** Module level, so the message box is never remounted (and never loses focus). */
const renderComposer = (props: ComposerProps) => <WebComposer {...props} />;

/**
 * Web behaviour for the chat's message box: see `WebComposer`, and closing the emoji panel when
 * the box takes focus.
 *
 * The library's keyboard button focuses the message box and then waits for a "keyboard did show"
 * event to close the panel. Browsers never send one, so the panel stayed open. Here the panel is
 * the same built-in grid, but it hands us the library's close function, which we call on focus
 * (from the keyboard button or a click in the box).
 */
export function useChatComposer(): ChatComposerProps {
  const closeRef = useRef<(() => void) | null>(null);

  return useMemo(
    () => ({
      emojiKeyboard: {
        renderEmojiKeyboard: ({ onSelect, onBackspace, onClose, bottomInset }) => (
          <EmojiPanel
            closeRef={closeRef}
            onSelect={onSelect}
            onBackspace={onBackspace}
            onClose={onClose}
            bottomInset={bottomInset}
          />
        ),
      },
      renderComposer,
      textInputProps: { onFocus: () => closeRef.current?.() },
    }),
    []
  );
}
