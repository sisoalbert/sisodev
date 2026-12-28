import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import { Pressable } from '@/components/pressable';
import { Spacing } from '@/constants/theme';
import { PEN_COLORS } from '@/lib/canvas-note';

type Props = {
  count: number;
  bottom: number;
  converting: boolean;
  onConvertToText: () => void;
  onStraighten: () => void;
  onRecolor: (color: string) => void;
  onDelete: () => void;
  onDone: () => void;
};

const INK = '#222222';

/**
 * Actions for strokes picked with the lasso: convert handwriting to typed text, straighten it,
 * recolour, delete. Drag inside the dashed box on the page to move the selection.
 */
export function InkSelectionBar({
  count,
  bottom,
  converting,
  onConvertToText,
  onStraighten,
  onRecolor,
  onDelete,
  onDone,
}: Props) {
  const [palette, setPalette] = useState(false);

  const action = (icon: NoteIconName, label: string, onPress: () => void, busy = false) => (
    <Pressable
      key={label}
      haptic={icon === 'trash' ? 'warning' : 'tap'}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: converting }}
      disabled={converting}
      onPress={onPress}
      style={({ pressed }) => [styles.action, (pressed || (converting && !busy)) && styles.dimmed]}>
      {busy ? <ActivityIndicator size="small" color={INK} /> : <NoteIcon name={icon} size={16} color={INK} />}
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={[styles.wrap, { bottom }]} pointerEvents="box-none">
      {palette ? (
        <View accessibilityRole="radiogroup" accessibilityLabel="Colour" style={[styles.card, styles.palette]}>
          {PEN_COLORS.map((ink) => (
            <Pressable
              key={ink.value}
              accessibilityRole="radio"
              accessibilityLabel={ink.label}
              onPress={() => {
                onRecolor(ink.value);
                setPalette(false);
              }}
              style={[styles.swatch, { backgroundColor: ink.value }]}
            />
          ))}
        </View>
      ) : null}
      <View style={styles.card}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          <Text style={styles.count}>{count === 1 ? '1 stroke' : `${count} strokes`}</Text>
          {action('toText', converting ? 'Reading…' : 'To text', onConvertToText, converting)}
          {action('straighten', 'Straighten', onStraighten)}
          {action('palette', 'Colour', () => setPalette((open) => !open))}
          {action('trash', 'Delete', onDelete)}
          {action('check', 'Done', onDone)}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: Spacing.three,
    right: Spacing.three,
    alignItems: 'center',
    gap: Spacing.two,
  },
  card: {
    maxWidth: '100%',
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.97)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#D5D8DD',
    boxShadow: '0 6px 16px rgba(0, 0, 0, 0.14)',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.two,
    paddingVertical: 6,
    gap: 2,
  },
  count: {
    fontSize: 12,
    color: '#60646C',
    paddingHorizontal: Spacing.two,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 999,
  },
  label: {
    fontSize: 13,
    fontWeight: '500',
    color: INK,
  },
  dimmed: {
    opacity: 0.5,
  },
  palette: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: Spacing.one,
    padding: Spacing.two,
    borderRadius: 20,
  },
  swatch: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(0, 0, 0, 0.2)',
  },
});
