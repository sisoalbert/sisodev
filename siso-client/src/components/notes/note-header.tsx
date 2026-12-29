import { useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import { MenuDivider, MenuItem, PopoverMenu } from '@/components/notes/popover-menu';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { MAX_NOTE_TITLE_LENGTH } from '@/lib/notes-api';

export const NOTE_HEADER_HEIGHT = 52;

type Props = {
  title: string;
  onTitleChange: (title: string) => void;
  onTitleBlur: () => void;
  saveLabel: string;
  saveError: boolean;
  loaded: boolean;
  readMode: boolean;
  onToggleReadMode: () => void;
  onOpenSorter: () => void;
  canSummarise: boolean;
  isSummarising: boolean;
  onSummarise: () => void;
  /** False while the note has no typed text (drawings are not shared). */
  canShare: boolean;
  onShare: () => void;
  /** Splits pages that are too long and closes gaps between continued ones. */
  onFitPages: () => void;
  isDeleting: boolean;
  onDelete: () => void;
  onBack: () => void;
};

/**
 * The note's top bar: back, inline title, then Reading mode, Page sorter and the overflow menu
 * (Summarise, Share, Fit text to pages, Delete). Insert (+) lives in the editor toolbar.
 */
export function NoteHeader(props: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [menu, setMenu] = useState<'more' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const top = Math.max(insets.top, Spacing.two);
  const menuTop = top + NOTE_HEADER_HEIGHT - Spacing.one;
  const menuRight = Math.max(Spacing.three, insets.right);

  const closeMenu = () => {
    setMenu(null);
    setConfirmDelete(false);
  };

  const iconButton = (
    icon: NoteIconName,
    label: string,
    onPress: () => void,
    options: { selected?: boolean; disabled?: boolean } = {}
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: options.selected, disabled: options.disabled }}
      disabled={options.disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.iconButton,
        options.selected && { backgroundColor: theme.backgroundSelected },
        (pressed || options.disabled) && styles.pressed,
      ]}>
      <NoteIcon name={icon} color={theme.text} />
    </Pressable>
  );

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: top,
          paddingLeft: Math.max(Spacing.two, insets.left),
          paddingRight: Math.max(Spacing.two, insets.right),
          backgroundColor: theme.background,
          borderBottomColor: theme.backgroundSelected,
        },
      ]}>
      <View style={styles.row}>
        {iconButton('back', 'Back', props.onBack)}

        <View style={styles.titleColumn}>
          <TextInput
            accessibilityLabel="Note title"
            value={props.title}
            onChangeText={props.onTitleChange}
            onBlur={props.onTitleBlur}
            editable={props.loaded && !props.readMode}
            maxLength={MAX_NOTE_TITLE_LENGTH}
            placeholder="Title"
            placeholderTextColor={theme.textSecondary}
            returnKeyType="done"
            numberOfLines={1}
            style={[styles.titleInput, { color: theme.text }]}
          />
          {props.saveLabel ? (
            <ThemedText
              accessibilityLiveRegion="polite"
              numberOfLines={1}
              themeColor="textSecondary"
              style={[styles.saveLabel, props.saveError && styles.errorText]}>
              {props.saveLabel}
            </ThemedText>
          ) : null}
        </View>

        {props.loaded ? (
          <View style={styles.actions}>
            {iconButton('book', props.readMode ? 'Exit reading mode' : 'Reading mode', props.onToggleReadMode, {
              selected: props.readMode,
            })}
            {iconButton('pages', 'Page sorter', props.onOpenSorter)}
            {iconButton('more', 'More options', () => setMenu('more'))}
          </View>
        ) : null}
      </View>

      <PopoverMenu visible={menu === 'more'} onClose={closeMenu} top={menuTop} right={menuRight}>
        <MenuItem
          icon="sparkle"
          label={props.isSummarising ? 'Summarising…' : 'Summarise with AI'}
          disabled={!props.canSummarise || props.isSummarising}
          onPress={() => {
            props.onSummarise();
            closeMenu();
          }}
          trailing={props.isSummarising ? <ActivityIndicator size="small" color={theme.text} /> : null}
        />
        <MenuItem
          icon="share"
          label="Share as text"
          disabled={!props.canShare}
          onPress={() => {
            props.onShare();
            closeMenu();
          }}
        />
        <MenuItem
          icon="pages"
          label="Fit text to pages"
          disabled={!props.canShare}
          onPress={() => {
            props.onFitPages();
            closeMenu();
          }}
        />
        <MenuDivider />
        <MenuItem
          icon="trash"
          destructive
          disabled={props.isDeleting}
          label={confirmDelete ? 'Tap again to delete this note' : 'Delete note'}
          onPress={() => {
            if (!confirmDelete) {
              setConfirmDelete(true);
              return;
            }
            closeMenu();
            props.onDelete();
          }}
        />
      </PopoverMenu>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    width: '100%',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  row: {
    height: NOTE_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  iconButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleColumn: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  titleInput: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '500',
    padding: 0,
    ...WebNoOutlineStyle,
  },
  saveLabel: {
    fontSize: 11,
    lineHeight: 14,
  },
  errorText: {
    color: '#e5484d',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  pressed: {
    opacity: 0.5,
  },
});
