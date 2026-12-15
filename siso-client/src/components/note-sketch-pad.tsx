import { useCallback, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { SpenCanvasView } from '@/components/spen-canvas';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSpen } from '@/hooks/use-spen';
import { useTheme } from '@/hooks/use-theme';
import type { SpenCanvasPoint } from '@/lib/spen-types';

const INK_COLORS = [
  { label: 'Ink', value: '#11140f' },
  { label: 'Blue', value: '#2b6de0' },
  { label: 'Crimson', value: '#d9383e' },
  { label: 'Forest', value: '#268c5b' },
] as const;

const STROKE_PRESETS = [
  { id: 'fine', label: 'Fine', min: 1.5, max: 6 },
  { id: 'medium', label: 'Med', min: 2.5, max: 14 },
  { id: 'bold', label: 'Bold', min: 4, max: 22 },
] as const;

type StrokePresetId = (typeof STROKE_PRESETS)[number]['id'];

export function NoteSketchPad() {
  const theme = useTheme();
  const [inkIndex, setInkIndex] = useState(0);
  const [strokeId, setStrokeId] = useState<StrokePresetId>('medium');
  const [clearToken, setClearToken] = useState(0);
  const [lastPoint, setLastPoint] = useState<SpenCanvasPoint | null>(null);

  const cycleInk = useCallback(() => {
    setInkIndex((current) => (current + 1) % INK_COLORS.length);
  }, []);

  const spen = useSpen({
    enabled: true,
    onButtonPress: cycleInk,
  });

  const activeInk = INK_COLORS[inkIndex];
  const activeStroke = STROKE_PRESETS.find((preset) => preset.id === strokeId) ?? STROKE_PRESETS[1];

  const handleClear = useCallback(() => {
    setClearToken((token) => token + 1);
    setLastPoint(null);
  }, []);

  const handleDraw = useCallback((point: SpenCanvasPoint) => {
    setLastPoint(point);
  }, []);

  if (!spen.isCanvasAvailable) {
    return (
      <View style={[styles.unavailable, { borderColor: theme.textSecondary }]}>
        <ThemedText type="smallBold">S Pen Canvas</ThemedText>
        <ThemedText themeColor="textSecondary" type="small" style={styles.unavailableBody}>
          {Platform.OS === 'android'
            ? 'S Pen drawing requires a native Android development build (bunx expo run:android).'
            : 'Pressure-sensitive S Pen sketching is available on Android devices with stylus support.'}
        </ThemedText>
      </View>
    );
  }

  const pressurePct = lastPoint ? Math.round(Math.max(0, Math.min(1, lastPoint.pressure)) * 100) : null;
  const tiltDeg = lastPoint ? Math.round((lastPoint.tilt * 180) / Math.PI) : null;

  const statusText =
    lastPoint && pressurePct !== null
      ? `${lastPoint.toolType === 'eraser' ? 'Eraser' : 'Stylus'} · ${pressurePct}% pressure${
          tiltDeg !== null && tiltDeg > 0 ? ` · ${tiltDeg}° tilt` : ''
        }`
      : spen.insertionState === 'detached'
        ? 'S Pen detached · ready to sketch'
        : spen.isSupported
          ? 'Touch with S Pen to draw · side button cycles ink'
          : 'Touch with stylus to draw';

  return (
    <View style={styles.container}>
      <View style={styles.controlsRow}>
        <View style={styles.swatchGroup} accessibilityRole="radiogroup" accessibilityLabel="Ink color">
          {INK_COLORS.map((swatch, index) => {
            const selected = index === inkIndex;
            return (
              <Pressable
                key={swatch.value}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={`${swatch.label} ink`}
                onPress={() => setInkIndex(index)}
                style={[
                  styles.swatchButton,
                  { borderColor: selected ? theme.text : 'transparent' },
                ]}>
                <View style={[styles.swatchDot, { backgroundColor: swatch.value }]} />
              </Pressable>
            );
          })}
        </View>

        <View
          style={[styles.strokeGroup, { borderColor: theme.text }]}
          accessibilityRole="radiogroup"
          accessibilityLabel="Stroke size">
          {STROKE_PRESETS.map((preset) => {
            const selected = preset.id === strokeId;
            return (
              <Pressable
                key={preset.id}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => setStrokeId(preset.id)}
                style={[
                  styles.strokeButton,
                  selected && { backgroundColor: theme.backgroundSelected },
                ]}>
                <ThemedText type="small" style={selected && styles.strokeLabelSelected}>
                  {preset.label}
                </ThemedText>
              </Pressable>
            );
          })}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear sketch"
          onPress={handleClear}
          style={({ pressed }) => [
            styles.clearButton,
            { borderColor: theme.text },
            pressed && styles.pressed,
          ]}>
          <Icon name="rotate-ccw" size={16} color={theme.text} />
        </Pressable>
      </View>

      <View style={[styles.canvasFrame, { borderColor: theme.text }]}>
        <SpenCanvasView
          style={styles.canvas}
          inkColor={activeInk.value}
          minStrokeWidth={activeStroke.min}
          maxStrokeWidth={activeStroke.max}
          clearToken={clearToken}
          onDraw={handleDraw}
        />
      </View>

      <ThemedText themeColor="textSecondary" type="small" style={styles.telemetry}>
        {statusText}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.two,
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    flexWrap: 'wrap',
  },
  swatchGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  swatchButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchDot: {
    width: 20,
    height: 20,
    borderRadius: 10,
  },
  strokeGroup: {
    flexDirection: 'row',
    borderWidth: 1.5,
    borderRadius: 10,
    overflow: 'hidden',
  },
  strokeButton: {
    paddingHorizontal: Spacing.two,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  strokeLabelSelected: {
    fontWeight: '700',
  },
  clearButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.65,
  },
  canvasFrame: {
    borderWidth: 1.5,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#e9eddf',
  },
  canvas: {
    width: '100%',
    height: 380,
    backgroundColor: '#e9eddf',
  },
  telemetry: {
    textAlign: 'center',
  },
  unavailable: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: 12,
    padding: Spacing.four,
    gap: Spacing.one,
    alignItems: 'center',
    minHeight: 240,
    justifyContent: 'center',
  },
  unavailableBody: {
    textAlign: 'center',
  },
});
