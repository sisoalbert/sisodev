import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import { MenuDivider, MenuItem, PopoverMenu } from '@/components/notes/popover-menu';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { PageInsertPosition } from '@/lib/canvas-note';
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
  insertDefault: PageInsertPosition;
  canAddPage: boolean;
  onAddPage: (position: PageInsertPosition) => void;
  /** Insert a sketch block into the page being edited. */
  onInsertSketch: () => void;
  /** Pick a photo and insert it into the page being edited. */
  onInsertImage: () => void;
  onSetInsertDefault: (position: PageInsertPosition) => void;
  onOpenSorter: () => void;
  canSummarise: boolean;
  isSummarising: boolean;
  onSummarise: () => void;
  isDeleting: boolean;
  onDelete: () => void;
  onBack: () => void;
};

/**
 * The note's top bar: back, inline title, then Reading mode, Insert (+), Page sorter and the
 * overflow menu (Summarise, Delete).
 */
export function NoteHeader(props: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [menu, setMenu] = useState<'insert' | 'more' | null>(null);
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
            {iconButton('plus', 'Insert', () => setMenu('insert'), { disabled: props.readMode })}
            {iconButton('pages', 'Page sorter', props.onOpenSorter)}
            {iconButton('more', 'More options', () => setMenu('more'))}
          </View>
        ) : null}
      </View>

      <PopoverMenu visible={menu === 'insert'} onClose={closeMenu} top={menuTop} right={menuRight}>
        <MenuItem
          icon="pen"
          label="Sketch"
          onPress={() => {
            props.onInsertSketch();
            closeMenu();
          }}
        />
        <MenuItem
          icon="image"
          label="Photo"
          onPress={() => {
            props.onInsertImage();
            closeMenu();
          }}
        />
        <MenuDivider />
        <MenuItem
          icon="plus"
          label="Add page"
          disabled={!props.canAddPage}
          onPress={() => {
            props.onAddPage(props.insertDefault);
            closeMenu();
          }}
          trailing={
            <View style={[styles.badge, { backgroundColor: theme.backgroundElement }]}>
              <ThemedText type="small" themeColor="textSecondary" style={styles.badgeText}>
                {props.insertDefault === 'top' ? 'Top' : 'Bottom'}
              </ThemedText>
            </View>
          }
        />
        <MenuItem
          icon="up"
          label="Add paper on top"
          disabled={!props.canAddPage}
          onPress={() => {
            props.onAddPage('top');
            closeMenu();
          }}
        />
        <MenuItem
          icon="down"
          label="Add paper at bottom"
          disabled={!props.canAddPage}
          onPress={() => {
            props.onAddPage('bottom');
            closeMenu();
          }}
        />
        <MenuDivider />
        <View style={styles.defaultBlock}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
            NEW PAPER GOES TO
          </ThemedText>
          <View style={styles.segment}>
            {(['top', 'bottom'] as const).map((position) => {
              const selected = props.insertDefault === position;
              return (
                <Pressable
                  key={position}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  onPress={() => props.onSetInsertDefault(position)}
                  style={[
                    styles.segmentButton,
                    { borderColor: selected ? theme.text : theme.backgroundSelected },
                    selected && { backgroundColor: theme.text },
                  ]}>
                  <ThemedText
                    type="smallBold"
                    style={{ color: selected ? theme.background : theme.text }}>
                    {position === 'top' ? 'Top' : 'Bottom'}
                  </ThemedText>
                </Pressable>
              );
            })}
          </View>
        </View>
      </PopoverMenu>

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
  badge: {
    borderRadius: 999,
    paddingHorizontal: Spacing.two,
    paddingVertical: 2,
  },
  badgeText: {
    fontSize: 11,
    lineHeight: 14,
  },
  defaultBlock: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    gap: Spacing.two,
  },
  sectionLabel: {
    fontSize: 10,
    lineHeight: 12,
    letterSpacing: 0.6,
  },
  segment: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  segmentButton: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
});
