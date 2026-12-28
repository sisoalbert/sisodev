import { SymbolView, type SymbolViewProps } from 'expo-symbols';

export type NoteIconName =
  | 'back'
  | 'book'
  | 'plus'
  | 'pages'
  | 'more'
  | 'keyboard'
  | 'pen'
  | 'eraser'
  | 'undo'
  | 'redo'
  | 'close'
  | 'up'
  | 'down'
  | 'right'
  | 'trash'
  | 'sparkle'
  | 'highlighter'
  | 'lasso'
  | 'toText'
  | 'straighten'
  | 'palette'
  | 'check'
  | 'tune'
  | 'shapes'
  | 'bullets'
  | 'numbers'
  | 'image'
  | 'cloud'
  | 'warning'
  | 'refresh'
  | 'link'
  | 'share';

/**
 * SF Symbols on iOS, Material Symbols on Android and web. `expo-symbols` is already in the
 * shipped binary and loads the Material font as a JS asset, so these icons work in an OTA
 * update (unlike new nano-icons glyphs, which are compiled into the binary's font).
 */
const SYMBOLS: Record<NoteIconName, SymbolViewProps['name']> = {
  back: { ios: 'chevron.left', android: 'arrow_back_ios_new', web: 'arrow_back_ios_new' },
  book: { ios: 'book', android: 'menu_book', web: 'menu_book' },
  plus: { ios: 'plus', android: 'add', web: 'add' },
  pages: { ios: 'square.stack', android: 'library_books', web: 'library_books' },
  more: { ios: 'ellipsis', android: 'more_vert', web: 'more_vert' },
  keyboard: { ios: 'keyboard', android: 'keyboard', web: 'keyboard' },
  pen: { ios: 'pencil.tip', android: 'edit', web: 'edit' },
  eraser: { ios: 'eraser', android: 'ink_eraser', web: 'ink_eraser' },
  undo: { ios: 'arrow.uturn.backward', android: 'undo', web: 'undo' },
  redo: { ios: 'arrow.uturn.forward', android: 'redo', web: 'redo' },
  close: { ios: 'xmark', android: 'close', web: 'close' },
  up: { ios: 'chevron.up', android: 'keyboard_arrow_up', web: 'keyboard_arrow_up' },
  down: { ios: 'chevron.down', android: 'keyboard_arrow_down', web: 'keyboard_arrow_down' },
  right: { ios: 'chevron.right', android: 'keyboard_arrow_right', web: 'keyboard_arrow_right' },
  trash: { ios: 'trash', android: 'delete', web: 'delete' },
  sparkle: { ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' },
  highlighter: { ios: 'highlighter', android: 'ink_highlighter', web: 'ink_highlighter' },
  lasso: { ios: 'lasso', android: 'lasso_select', web: 'lasso_select' },
  toText: { ios: 'character.textbox', android: 'text_fields', web: 'text_fields' },
  straighten: { ios: 'ruler', android: 'straighten', web: 'straighten' },
  palette: { ios: 'paintpalette', android: 'palette', web: 'palette' },
  check: { ios: 'checkmark', android: 'check', web: 'check' },
  tune: { ios: 'slider.horizontal.3', android: 'tune', web: 'tune' },
  shapes: { ios: 'square.on.circle', android: 'interests', web: 'interests' },
  bullets: { ios: 'list.bullet', android: 'format_list_bulleted', web: 'format_list_bulleted' },
  numbers: { ios: 'list.number', android: 'format_list_numbered', web: 'format_list_numbered' },
  image: { ios: 'photo', android: 'image', web: 'image' },
  cloud: { ios: 'icloud.and.arrow.up', android: 'cloud_upload', web: 'cloud_upload' },
  warning: { ios: 'exclamationmark.triangle', android: 'warning', web: 'warning' },
  refresh: { ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' },
  link: { ios: 'link', android: 'link', web: 'link' },
  share: { ios: 'square.and.arrow.up', android: 'share', web: 'share' },
};

type Props = { name: NoteIconName; size?: number; color: string };

export function NoteIcon({ name, size = 20, color }: Props) {
  return (
    <SymbolView
      name={SYMBOLS[name]}
      size={size}
      tintColor={color}
      weight="regular"
      style={{ pointerEvents: 'none' }}
    />
  );
}
