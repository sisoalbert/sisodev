import { Platform } from 'react-native';

import type { NoteIconName } from '@/components/notes/note-icons';
import type { StyleState } from '@/components/notes/rich-page-editor';

export type FormatAction =
  | 'h1'
  | 'h2'
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'bullets'
  | 'numbers'
  | 'link';

export type FormatItem = {
  action: FormatAction;
  /** Accessibility label. */
  label: string;
  /** Text drawn on the button, when it has no icon. */
  glyph?: string;
  icon?: NoteIconName;
  glyphStyle?: { fontWeight?: '800'; fontStyle?: 'italic'; textDecorationLine?: 'underline' | 'line-through' };
};

/** The format buttons of the toolbar's keyboard mode, in order. */
export const FORMAT_ITEMS: readonly FormatItem[] = [
  { action: 'h1', label: 'Heading 1', glyph: 'H1' },
  { action: 'h2', label: 'Heading 2', glyph: 'H2' },
  { action: 'bold', label: 'Bold', glyph: 'B', glyphStyle: { fontWeight: '800' } },
  { action: 'italic', label: 'Italic', glyph: 'I', glyphStyle: { fontStyle: 'italic' } },
  { action: 'underline', label: 'Underline', glyph: 'U', glyphStyle: { textDecorationLine: 'underline' } },
  {
    action: 'strikethrough',
    label: 'Strikethrough',
    glyph: 'S',
    glyphStyle: { textDecorationLine: 'line-through' },
  },
  { action: 'bullets', label: 'Bulleted list', icon: 'bullets' },
  { action: 'numbers', label: 'Numbered list', icon: 'numbers' },
  { action: 'link', label: 'Link', icon: 'link' },
];

/** Whether the formatting at the caret has this action switched on (lights its button). */
export function isFormatActive(state: StyleState | null, action: FormatAction): boolean {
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
    case 'link':
      return state.link.isActive;
  }
}

/**
 * Props for a button that must not take focus from the editor. On web, pressing a button moves
 * focus out of the editor and drops its selection, so the format (or Enter) would go nowhere;
 * cancelling the mouse-down keeps focus where it is. Native buttons already leave it alone.
 */
export const KEEP_EDITOR_FOCUS =
  Platform.OS === 'web'
    ? ({ onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault() } as object)
    : null;
