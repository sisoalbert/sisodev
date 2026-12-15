import { Pressable, StyleSheet, View } from 'react-native';

import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { INK_COLORS } from '@/lib/canvas-note';

export type NoteTool = 'keyboard' | 'pen' | 'eraser';
export type NoteToolbarOrientation = 'vertical' | 'horizontal';

export const SIDE_TOOLBAR_WIDTH = 48;

type Props = {
  tool: NoteTool;
  color: string;
  canUndo: boolean;
  canRedo: boolean;
  orientation?: NoteToolbarOrientation;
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

/** The docked MVP tool palette (right edge on wide screens, top bar below the header on mobile): tools, three inks, undo and redo. */
export function NoteSideToolbar({
  tool,
  color,
  canUndo,
  canRedo,
  orientation = 'vertical',
  onToolChange,
  onColorChange,
  onUndo,
  onRedo,
}: Props) {
  const theme = useTheme();
  const isHorizontal = orientation === 'horizontal';
  const groupStyle = isHorizontal ? styles.groupHorizontal : styles.group;
  const dividerStyle = isHorizontal ? styles.dividerHorizontal : styles.divider;

  return (
    <View
      style={[
        isHorizontal ? styles.barHorizontal : styles.bar,
        {
          backgroundColor: theme.background,
          borderLeftColor: theme.backgroundSelected,
          borderBottomColor: theme.backgroundSelected,
        },
      ]}>
      <View accessibilityRole="radiogroup" accessibilityLabel="Tool" style={groupStyle}>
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

      <View style={[dividerStyle, { backgroundColor: theme.backgroundSelected }]} />

      <View accessibilityRole="radiogroup" accessibilityLabel="Ink color" style={groupStyle}>
        {INK_COLORS.map((ink) => {
          const inkColor = ink.value;
          const selected = inkColor === color;
          return (
            <Pressable
              key={inkColor}
              accessibilityRole="radio"
              accessibilityLabel={`${ink.label} ink`}
              accessibilityState={{ selected }}
              onPress={() => onColorChange(inkColor)}
              style={[
                styles.swatchRing,
                { borderColor: selected ? theme.textSecondary : 'transparent' },
              ]}>
              <View style={[styles.swatch, { backgroundColor: inkColor }]} />
            </Pressable>
          );
        })}
      </View>

      <View style={[dividerStyle, { backgroundColor: theme.backgroundSelected }]} />

      <View style={groupStyle}>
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
  barHorizontal: {
    width: '100%',
    height: SIDE_TOOLBAR_WIDTH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
    gap: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  group: {
    alignItems: 'center',
    gap: Spacing.two,
  },
  groupHorizontal: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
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
  dividerHorizontal: {
    width: StyleSheet.hairlineWidth,
    height: 24,
    marginHorizontal: Spacing.half,
  },
  disabled: {
    opacity: 0.35,
  },
  pressed: {
    opacity: 0.6,
  },
});
