import { Modal, StyleSheet, Switch, Text, View } from 'react-native';

import { NoteSketchPad } from '@/components/note-sketch-pad';
import { NoteIcon } from '@/components/notes/note-icons';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  ERASER_SIZES,
  HIGHLIGHTER_COLORS,
  PAGE_WIDTH,
  PEN_COLORS,
  PEN_SIZES,
  type Stroke,
  type StrokePoint,
} from '@/lib/canvas-note';
import { haptic } from '@/lib/haptics';
import { brushFor, type PenSettings, WRITING_PENS } from '@/lib/pen-settings';

export type SettingsTool = 'pen' | 'highlighter' | 'eraser';

type Props = {
  tool: SettingsTool | null;
  settings: PenSettings;
  onChange: (settings: PenSettings) => void;
  onClose: () => void;
};

const PREVIEW_WIDTH = 280;
const PREVIEW_HEIGHT = 64;
const TITLES: Record<SettingsTool, string> = { pen: 'Pen', highlighter: 'Highlighter', eraser: 'Eraser' };

/** A sample wave in page units with rising pressure, to preview the pen. */
function previewPoints(): StrokePoint[] {
  const points: StrokePoint[] = [];
  const units = PAGE_WIDTH;
  for (let i = 0; i <= 48; i += 1) {
    const t = i / 48;
    points.push([
      Math.round(60 + t * (units - 120)),
      Math.round(115 + Math.sin(t * Math.PI * 2) * 60),
      Math.round((0.25 + 0.7 * Math.sin(t * Math.PI)) * 100) / 100,
    ]);
  }
  return points;
}
const PREVIEW_POINTS = previewPoints();
const NO_ERASER = { mode: 'stroke', size: 0 } as const;

/** Pen, highlighter or eraser settings: opens when you tap the tool that is already selected. */
export function PenSettingsSheet({ tool, settings, onChange, onClose }: Props) {
  const theme = useTheme();
  if (!tool) {
    return null;
  }
  const isPen = tool === 'pen';
  const isHighlighter = tool === 'highlighter';
  const brush = tool === 'eraser' ? null : brushFor(settings, isHighlighter);
  const sampleStroke: Stroke[] = brush ? [{ id: 'preview', ...brush, points: PREVIEW_POINTS }] : [];

  const sizes = isPen ? PEN_SIZES[settings.pen.type] : isHighlighter ? PEN_SIZES.highlighter : ERASER_SIZES;
  const sizeIndex = isPen ? settings.pen.size : isHighlighter ? settings.highlighter.size : settings.eraser.sizeIndex;
  const colors = isPen ? PEN_COLORS : isHighlighter ? HIGHLIGHTER_COLORS : [];
  const color = isPen ? settings.pen.color : settings.highlighter.color;

  const setSize = (index: number) => {
    if (isPen) {
      onChange({ ...settings, pen: { ...settings.pen, size: index } });
    } else if (isHighlighter) {
      onChange({ ...settings, highlighter: { ...settings.highlighter, size: index } });
    } else {
      onChange({ ...settings, eraser: { ...settings.eraser, sizeIndex: index, size: ERASER_SIZES[index] } });
    }
  };
  const setColor = (value: string) =>
    onChange(
      isPen
        ? { ...settings, pen: { ...settings.pen, color: value } }
        : { ...settings, highlighter: { ...settings.highlighter, color: value } }
    );

  const chip = (label: string, selected: boolean, onPress: () => void) => (
    <Pressable
      key={label}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        { borderColor: theme.backgroundSelected },
        selected && { backgroundColor: theme.text, borderColor: theme.text },
        pressed && styles.pressed,
      ]}>
      <Text style={[styles.chipText, { color: selected ? theme.background : theme.text }]}>{label}</Text>
    </Pressable>
  );

  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <Pressable haptic={false} accessibilityLabel="Close settings" style={styles.backdrop} onPress={onClose} />
      <View style={styles.center} pointerEvents="box-none">
        <View
          accessibilityViewIsModal
          style={[styles.card, { backgroundColor: theme.background, borderColor: theme.backgroundSelected }]}>
          <View style={styles.titleRow}>
            <ThemedText type="smallBold">{TITLES[tool]}</ThemedText>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8}>
              <NoteIcon name="close" size={16} color={theme.text} />
            </Pressable>
          </View>

          {brush ? (
            <View style={styles.preview}>
              <NoteSketchPad
                strokes={sampleStroke}
                width={PREVIEW_WIDTH}
                height={PREVIEW_HEIGHT}
                tool={null}
                brush={brush}
                eraser={NO_ERASER}
                autoShape={false}
                engine="touch"
                selection={null}
              />
            </View>
          ) : null}

          {isPen ? (
            <View accessibilityRole="radiogroup" accessibilityLabel="Pen type" style={styles.row}>
              {WRITING_PENS.map((pen) =>
                chip(pen.label, settings.pen.type === pen.type, () =>
                  onChange({ ...settings, pen: { ...settings.pen, type: pen.type } })
                )
              )}
            </View>
          ) : null}

          {tool === 'eraser' ? (
            <View accessibilityRole="radiogroup" accessibilityLabel="Eraser mode" style={styles.row}>
              {chip('Whole strokes', settings.eraser.mode === 'stroke', () =>
                onChange({ ...settings, eraser: { ...settings.eraser, mode: 'stroke' } })
              )}
              {chip('Only what I touch', settings.eraser.mode === 'area', () =>
                onChange({ ...settings, eraser: { ...settings.eraser, mode: 'area' } })
              )}
            </View>
          ) : null}

          <View accessibilityRole="radiogroup" accessibilityLabel="Size" style={styles.sizes}>
            {sizes.map((size, index) => {
              const selected = index === sizeIndex;
              const dot = 6 + index * 4;
              return (
                <Pressable
                  key={size}
                  accessibilityRole="radio"
                  accessibilityLabel={`Size ${index + 1}`}
                  accessibilityState={{ selected }}
                  onPress={() => setSize(index)}
                  style={[styles.sizeButton, selected && { backgroundColor: theme.backgroundSelected }]}>
                  <View
                    style={{
                      width: dot,
                      height: dot,
                      borderRadius: dot / 2,
                      backgroundColor: tool === 'eraser' ? theme.textSecondary : color,
                      opacity: isHighlighter ? 0.6 : 1,
                    }}
                  />
                </Pressable>
              );
            })}
          </View>

          {colors.length > 0 ? (
            <View accessibilityRole="radiogroup" accessibilityLabel="Colour" style={styles.colors}>
              {colors.map((ink) => {
                const selected = ink.value === color;
                return (
                  <Pressable
                    key={ink.value}
                    accessibilityRole="radio"
                    accessibilityLabel={ink.label}
                    accessibilityState={{ selected }}
                    onPress={() => setColor(ink.value)}
                    style={[styles.swatchRing, { borderColor: selected ? theme.text : 'transparent' }]}>
                    <View style={[styles.swatch, { backgroundColor: ink.value }]}>
                      {selected ? <NoteIcon name="check" size={12} color={isHighlighter ? '#111111' : '#FFFFFF'} /> : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {isPen ? (
            <View style={styles.toggleRow}>
              <NoteIcon name="shapes" size={16} color={theme.text} />
              <View style={styles.toggleText}>
                <ThemedText type="small">Auto-fix shapes</ThemedText>
                <ThemedText type="small" themeColor="textSecondary" style={styles.hint}>
                  Lines, rectangles, triangles and circles come out clean
                </ThemedText>
              </View>
              <Switch
                accessibilityLabel="Auto-fix shapes"
                value={settings.autoShape}
                onValueChange={(autoShape) => {
                  haptic('select');
                  onChange({ ...settings, autoShape });
                }}
              />
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    position: 'absolute',
    inset: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.12)',
  },
  center: {
    position: 'absolute',
    inset: 0,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  card: {
    width: 320,
    maxWidth: '100%',
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: Spacing.three,
    boxShadow: '0 12px 32px rgba(0, 0, 0, 0.18)',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  preview: {
    alignSelf: 'center',
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '500',
  },
  sizes: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  sizeButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  colors: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  swatchRing: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatch: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(0, 0, 0, 0.15)',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  toggleText: {
    flex: 1,
  },
  hint: {
    fontSize: 12,
  },
  pressed: {
    opacity: 0.6,
  },
});
