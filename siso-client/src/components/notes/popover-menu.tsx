import type { ReactNode } from 'react';
import { Modal, StyleSheet, View } from 'react-native';

import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type PopoverMenuProps = {
  visible: boolean;
  onClose: () => void;
  /** Distance from the top of the window to the menu's top edge. */
  top: number;
  /** Anchor from the right edge of the window (header menus) … */
  right?: number;
  /** … or from the left (menus opened from a toolbar button). */
  left?: number;
  children: ReactNode;
};

/** A small dropdown card anchored to the button that opened it. */
export function PopoverMenu({ visible, onClose, top, right, left, children }: PopoverMenuProps) {
  const theme = useTheme();
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose}>
      <Pressable haptic={false} accessibilityLabel="Close menu" style={StyleSheet.absoluteFill} onPress={onClose} />
      <View
        accessibilityRole="menu"
        style={[
          styles.card,
          { top, right, left, backgroundColor: theme.background, borderColor: theme.backgroundSelected },
        ]}>
        {children}
      </View>
    </Modal>
  );
}

type MenuItemProps = {
  label: string;
  icon?: NoteIconName;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  trailing?: ReactNode;
};

export function MenuItem({ label, icon, onPress, destructive, disabled, trailing }: MenuItemProps) {
  const theme = useTheme();
  const color = destructive ? '#e5484d' : theme.text;
  return (
    <Pressable
      haptic={destructive ? 'warning' : 'tap'}
      accessibilityRole="menuitem"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.item,
        pressed && { backgroundColor: theme.backgroundElement },
        disabled && styles.disabled,
      ]}>
      {icon ? <NoteIcon name={icon} size={16} color={color} /> : null}
      <ThemedText type="small" style={[styles.itemLabel, { color }]}>
        {label}
      </ThemedText>
      {trailing}
    </Pressable>
  );
}

export function MenuDivider() {
  const theme = useTheme();
  return <View style={[styles.divider, { backgroundColor: theme.backgroundSelected }]} />;
}

const styles = StyleSheet.create({
  card: {
    position: 'absolute',
    minWidth: 240,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: Spacing.one,
    boxShadow: '0 10px 24px rgba(0, 0, 0, 0.14)',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: 10,
  },
  itemLabel: {
    flex: 1,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: Spacing.one,
  },
  disabled: {
    opacity: 0.4,
  },
});
