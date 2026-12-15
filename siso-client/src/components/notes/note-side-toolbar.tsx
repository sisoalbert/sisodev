import { Pressable, StyleSheet, View } from 'react-native';

import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { INK_COLORS } from '@/lib/canvas-note';

export type NoteTool = 'keyboard' | 'pen' | 'eraser';

export const SIDE_TOOLBAR_WIDTH = 48;

type Props = {
  tool: NoteTool;
  color: string;
  canUndo: boolean;
  canRedo: boolean;
  onToolChange: (tool: NoteTool) => void;
  onColorChange: (color: string) => void;
  onUndo: () => void;
  onRedo: () => void;
};

const TOOLS: { tool: NoteTool; icon: NoteIconName; label: string }[] = [
  { tool: 'keyboard', icon: 'keyboard', label: 'Keyboard' },
  { tool: 'pen', icon: 'pen', label: 'Pen' },
  { tool: 'eraser', icon: 'eraser', label: 'Eraser' },
];

/** The docked MVP tool palette on the right edge: tools, three inks, undo and redo. */
export function NoteSideToolbar({
  tool,
  color,
  canUndo,
  canRedo,
  onToolChange,
  onColorChange,
  onUndo,
  onRedo,
}: Props) {
  const theme = useTheme();

  return (
    <View
      style={[
        styles.bar,
        { backgroundColor: theme.background, borderLeftColor: theme.backgroundSelected },
      ]}>
      <View accessibilityRole="radiogroup" accessibilityLabel="Tool" style={styles.group}>
        {TOOLS.map((item) => {
          const selected = item.tool === tool;
          return (
            <Pressable
              key={item.tool}
              accessibilityRole="radio"
              accessibilityLabel={item.label}
              accessibilityState={{ selected }}
              onPress={() => onToolChange(item.tool)}
              style={({ pressed }) => [
                styles.toolButton,
                selected && { backgroundColor: theme.backgroundSelected },
                pressed && styles.pressed,
              ]}>
              <NoteIcon name={item.icon} size={18} color={theme.text} />
            </Pressable>
          );
        })}
      </View>

      <View style={[styles.divider, { backgroundColor: theme.backgroundSelected }]} />

      <View accessibilityRole="radiogroup" accessibilityLabel="Ink color" style={styles.group}>
        {INK_COLORS.map((ink) => {
          const selected = ink.value === color;
          return (
            <Pressable
              key={ink.value}
              accessibilityRole="radio"
              accessibilityLabel={`${ink.label} ink`}
              accessibilityState={{ selected }}
              onPress={() => onColorChange(ink.value)}
              style={[
                styles.swatchRing,
                { borderColor: selected ? theme.textSecondary : 'transparent' },
              ]}>
              <View style={[styles.swatch, { backgroundColor: ink.value }]} />
            </Pressable>
          );
        })}
      </View>

      <View style={[styles.divider, { backgroundColor: theme.backgroundSelected }]} />

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Undo"
        accessibilityState={{ disabled: !canUndo }}
        disabled={!canUndo}
        onPress={onUndo}
        style={({ pressed }) => [styles.toolButton, !canUndo && styles.disabled, pressed && styles.pressed]}>
        <NoteIcon name="undo" size={18} color={theme.text} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Redo"
        accessibilityState={{ disabled: !canRedo }}
        disabled={!canRedo}
        onPress={onRedo}
        style={({ pressed }) => [styles.toolButton, !canRedo && styles.disabled, pressed && styles.pressed]}>
        <NoteIcon name="redo" size={18} color={theme.text} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    width: SIDE_TOOLBAR_WIDTH,
    alignItems: 'center',
    paddingVertical: Spacing.three,
    gap: Spacing.two,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  group: {
    alignItems: 'center',
    gap: Spacing.two,
  },
  toolButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchRing: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatch: {
    width: 20,
    height: 20,
    borderRadius: 10,
  },
  divider: {
    width: 24,
    height: StyleSheet.hairlineWidth,
    marginVertical: Spacing.one,
  },
  disabled: {
    opacity: 0.35,
  },
  pressed: {
    opacity: 0.6,
  },
});
