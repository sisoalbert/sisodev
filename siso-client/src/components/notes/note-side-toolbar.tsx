import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type NoteTool = 'keyboard' | 'pen' | 'highlighter' | 'eraser' | 'lasso';
export type NoteToolbarOrientation = 'vertical' | 'horizontal';

/** Tools with a settings sheet (tap the tool again, or long-press it). */
export type ConfigurableTool = 'pen' | 'highlighter' | 'eraser';

export const SIDE_TOOLBAR_WIDTH = 48;

type Props = {
  tool: NoteTool;
  /** The pen's colour (or the highlighter's, while it is the tool). */
  color: string;
  /** Quick colours for the current pen. */
  swatches: readonly { label: string; value: string }[];
  canUndo: boolean;
  canRedo: boolean;
  orientation?: NoteToolbarOrientation;
  onToolChange: (tool: NoteTool) => void;
  onColorChange: (color: string) => void;
  onOpenSettings: (tool: ConfigurableTool) => void;
  onUndo: () => void;
  onRedo: () => void;
};

const TOOLS: { tool: NoteTool; icon: NoteIconName; label: string }[] = [
  { tool: 'keyboard', icon: 'keyboard', label: 'Keyboard' },
  { tool: 'pen', icon: 'pen', label: 'Pen' },
  { tool: 'highlighter', icon: 'highlighter', label: 'Highlighter' },
  { tool: 'eraser', icon: 'eraser', label: 'Eraser' },
  { tool: 'lasso', icon: 'lasso', label: 'Lasso select' },
];

const isConfigurable = (tool: NoteTool): tool is ConfigurableTool =>
  tool === 'pen' || tool === 'highlighter' || tool === 'eraser';

/**
 * The docked tool palette (right edge on wide screens, a scrolling bar below the header on
 * phones): tools, quick colours, undo and redo. Tapping the selected pen, highlighter or eraser
 * again opens its settings, as in Samsung Notes.
 */
export function NoteSideToolbar({
  tool,
  color,
  swatches,
  canUndo,
  canRedo,
  orientation = 'vertical',
  onToolChange,
  onColorChange,
  onOpenSettings,
  onUndo,
  onRedo,
}: Props) {
  const theme = useTheme();
  const isHorizontal = orientation === 'horizontal';
  const groupStyle = isHorizontal ? styles.groupHorizontal : styles.group;
  const dividerStyle = isHorizontal ? styles.dividerHorizontal : styles.divider;

  const content = (
    <>
      <View accessibilityRole="radiogroup" accessibilityLabel="Tool" style={groupStyle}>
        {TOOLS.map((item) => {
          const selected = item.tool === tool;
          const configurable = isConfigurable(item.tool);
          return (
            <Pressable
              key={item.tool}
              accessibilityRole="radio"
              accessibilityLabel={item.label}
              accessibilityHint={configurable ? 'Tap again for settings' : undefined}
              accessibilityState={{ selected }}
              onPress={() => {
                if (selected && isConfigurable(item.tool)) {
                  onOpenSettings(item.tool);
                } else {
                  onToolChange(item.tool);
                }
              }}
              onLongPress={
                isConfigurable(item.tool)
                  ? () => {
                      onToolChange(item.tool);
                      onOpenSettings(item.tool as ConfigurableTool);
                    }
                  : undefined
              }
              style={({ pressed }) => [
                styles.toolButton,
                selected && { backgroundColor: theme.backgroundSelected },
                pressed && styles.pressed,
              ]}>
              <NoteIcon name={item.icon} size={18} color={theme.text} />
              {selected && configurable ? (
                <View style={[styles.settingsDot, { backgroundColor: theme.textSecondary }]} />
              ) : null}
            </Pressable>
          );
        })}
      </View>

      <View style={[dividerStyle, { backgroundColor: theme.backgroundSelected }]} />

      <View accessibilityRole="radiogroup" accessibilityLabel="Ink color" style={groupStyle}>
        {swatches.map((ink) => {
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
    </>
  );

  if (isHorizontal) {
    return (
      <View style={[styles.barHorizontal, { backgroundColor: theme.background, borderBottomColor: theme.backgroundSelected }]}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}>
          {content}
        </ScrollView>
      </View>
    );
  }

  return (
    <ScrollView
      style={[styles.bar, { backgroundColor: theme.background, borderLeftColor: theme.backgroundSelected }]}
      contentContainerStyle={styles.barContent}
      showsVerticalScrollIndicator={false}>
      {content}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  bar: {
    width: SIDE_TOOLBAR_WIDTH,
    flex: 1,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  barContent: {
    alignItems: 'center',
    paddingVertical: Spacing.three,
    gap: Spacing.two,
  },
  barHorizontal: {
    width: '100%',
    height: SIDE_TOOLBAR_WIDTH,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  scrollContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
    gap: Spacing.two,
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
  settingsDot: {
    position: 'absolute',
    bottom: 4,
    width: 3,
    height: 3,
    borderRadius: 1.5,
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
