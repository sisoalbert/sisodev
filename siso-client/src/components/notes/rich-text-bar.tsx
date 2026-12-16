import { Platform, Pressable, ScrollView, StyleSheet, Text } from 'react-native';

import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import type { StyleState } from '@/components/notes/rich-page-editor';

/** Background of the bar, shared with the padding under it on screens with system bars. */
export const FORMAT_BAR_COLOR = '#F2F3F5';

export type FormatAction =
  | 'h1'
  | 'h2'
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'bullets'
  | 'numbers';

type Item = { action: FormatAction; label: string; icon?: NoteIconName; textStyle?: object };

const ITEMS: Item[] = [
  { action: 'h1', label: 'Heading 1' },
  { action: 'h2', label: 'Heading 2' },
  { action: 'bold', label: 'Bold', textStyle: { fontWeight: '800' } },
  { action: 'italic', label: 'Italic', textStyle: { fontStyle: 'italic' } },
  { action: 'underline', label: 'Underline', textStyle: { textDecorationLine: 'underline' } },
  { action: 'strikethrough', label: 'Strikethrough', textStyle: { textDecorationLine: 'line-through' } },
  { action: 'bullets', label: 'Bulleted list', icon: 'bullets' },
  { action: 'numbers', label: 'Numbered list', icon: 'numbers' },
];

const GLYPHS: Record<FormatAction, string> = {
  h1: 'H1',
  h2: 'H2',
  bold: 'B',
  italic: 'I',
  underline: 'U',
  strikethrough: 'S',
  bullets: '',
  numbers: '',
};

function isActive(state: StyleState | null, action: FormatAction): boolean {
  if (!state) {
    return false;
  }
  switch (action) {
    case 'h1':
      return state.heading.isActive && state.heading.level === 1;
    case 'h2':
      return state.heading.isActive && state.heading.level === 2;
    case 'bold':
      return state.bold.isActive;
    case 'italic':
      return state.italic.isActive;
    case 'underline':
      return state.underline.isActive;
    case 'strikethrough':
      return state.strikethrough.isActive;
    case 'bullets':
      return state.unorderedList.isActive;
    case 'numbers':
      return state.orderedList.isActive;
  }
}

/**
 * On web, pressing a button moves focus out of the editor and drops its selection, so Enter and
 * the format itself would go nowhere. Cancelling the mouse-down keeps focus in the editor.
 */
const KEEP_EDITOR_FOCUS =
  Platform.OS === 'web'
    ? ({ onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault() } as object)
    : null;

type Props = {
  state: StyleState | null;
  onFormat: (action: FormatAction) => void;
};

/**
 * Formatting buttons for the page being typed on, shown above the keyboard. They sit outside
 * the page scroll view and are not inputs, so tapping one leaves the editor's selection and the
 * keyboard as they are.
 */
export function RichTextBar({ state, onFormat }: Props) {
  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      style={styles.bar}
      contentContainerStyle={styles.content}>
      {ITEMS.map((item) => {
        const active = isActive(state, item.action);
        return (
          <Pressable
            key={item.action}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityState={{ selected: active }}
            {...KEEP_EDITOR_FOCUS}
            onPress={() => onFormat(item.action)}
            style={({ pressed }) => [styles.button, active && styles.active, pressed && styles.pressed]}>
            {item.icon ? (
              <NoteIcon name={item.icon} size={18} color={active ? '#FFFFFF' : '#2B2F36'} />
            ) : (
              <Text style={[styles.glyph, item.textStyle, active && styles.glyphActive]}>
                {GLYPHS[item.action]}
              </Text>
            )}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexGrow: 0,
    backgroundColor: FORMAT_BAR_COLOR,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#D5D8DD',
  },
  content: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 6,
    alignItems: 'center',
  },
  button: {
    minWidth: 40,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  active: {
    backgroundColor: '#2B2F36',
  },
  pressed: {
    opacity: 0.6,
  },
  glyph: {
    fontSize: 15,
    fontWeight: '600',
    color: '#2B2F36',
  },
  glyphActive: {
    color: '#FFFFFF',
  },
});
