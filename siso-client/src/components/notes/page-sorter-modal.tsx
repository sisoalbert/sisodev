import { Modal, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { NoteSketchPad } from '@/components/note-sketch-pad';
import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import { PAPER_COLOR, PAPER_INK } from '@/components/notes/note-page-card';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import type { NoteEngine } from '@/hooks/use-note-engine';
import { useTheme } from '@/hooks/use-theme';
import { markdownToPlainText } from '@/lib/markdown-text';
import {
  type NotePage,
  PAGE_HEIGHT,
  PAGE_PADDING,
  PAGE_WIDTH,
  type PageInsertPosition,
  PEN_WIDTH,
  TEXT_FONT_SIZE,
  TEXT_LINE_HEIGHT,
} from '@/lib/canvas-note';

const THUMB_BRUSH = { tool: 'pen', color: PAPER_INK, width: PEN_WIDTH } as const;
const THUMB_ERASER = { mode: 'stroke', size: 0 } as const;

type Props = {
  visible: boolean;
  pages: NotePage[];
  activePageId: string | null;
  insertDefault: PageInsertPosition;
  engine: NoteEngine;
  canAddPage: boolean;
  onClose: () => void;
  onSelect: (pageId: string) => void;
  onMove: (pageId: string, offset: number) => void;
  onDelete: (pageId: string) => void;
  onAddPage: (position: PageInsertPosition) => void;
};

/** Thumbnails of every page: jump to a page, reorder, delete, or add paper. */
export function PageSorterModal({
  visible,
  pages,
  activePageId,
  insertDefault,
  engine,
  canAddPage,
  onClose,
  onSelect,
  onMove,
  onDelete,
  onAddPage,
}: Props) {
  const theme = useTheme();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const sheetWidth = Math.min(560, windowWidth - Spacing.four * 2);
  const columns = sheetWidth > 420 ? 4 : 3;
  const thumbWidth = Math.floor((sheetWidth - Spacing.four * 2 - Spacing.two * (columns - 1)) / columns);
  const scale = thumbWidth / PAGE_WIDTH;

  const smallButton = (icon: NoteIconName, label: string, onPress: () => void, disabled = false) => (
    <Pressable
      haptic={icon === 'trash' ? 'warning' : 'tap'}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.smallButton,
        { backgroundColor: theme.backgroundElement },
        (pressed || disabled) && styles.dimmed,
      ]}>
      <NoteIcon name={icon} size={14} color={icon === 'trash' ? '#e5484d' : theme.text} />
    </Pressable>
  );

  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose}>
      <Pressable haptic={false} accessibilityLabel="Close page sorter" style={styles.backdrop} onPress={onClose} />
      <View style={styles.center}>
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { width: sheetWidth, maxHeight: windowHeight * 0.8, backgroundColor: theme.background },
          ]}>
          <View style={[styles.sheetHeader, { borderBottomColor: theme.backgroundSelected }]}>
            <ThemedText type="smallBold">Pages ({pages.length})</ThemedText>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.close}>
              <NoteIcon name="close" size={18} color={theme.text} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.grid}>
            {pages.map((page, index) => {
              const selected = page.id === activePageId;
              return (
                <View key={page.id} style={[styles.cell, { width: thumbWidth }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Go to page ${index + 1}`}
                    onPress={() => onSelect(page.id)}
                    style={[
                      styles.thumb,
                      {
                        width: thumbWidth,
                        height: PAGE_HEIGHT * scale,
                        borderColor: selected ? theme.text : theme.backgroundSelected,
                      },
                    ]}>
                    <Text
                      numberOfLines={Math.floor((PAGE_HEIGHT - PAGE_PADDING * 2) / TEXT_LINE_HEIGHT)}
                      style={[
                        styles.thumbText,
                        {
                          margin: PAGE_PADDING * scale,
                          fontSize: Math.max(2, TEXT_FONT_SIZE * scale),
                          lineHeight: Math.max(3, TEXT_LINE_HEIGHT * scale),
                        },
                      ]}>
                      {markdownToPlainText(page.markdown)}
                    </Text>
                    <NoteSketchPad
                      strokes={page.strokes}
                      width={thumbWidth}
                      height={PAGE_HEIGHT * scale}
                      tool={null}
                      brush={THUMB_BRUSH}
                      eraser={THUMB_ERASER}
                      autoShape={false}
                      engine={engine}
                      selection={null}
                    />
                  </Pressable>
                  <View style={styles.cellFooter}>
                    {smallButton('up', `Move page ${index + 1} earlier`, () => onMove(page.id, -1), index === 0)}
                    <ThemedText type="small" style={styles.pageNumber}>
                      {index + 1}
                    </ThemedText>
                    {smallButton(
                      'down',
                      `Move page ${index + 1} later`,
                      () => onMove(page.id, 1),
                      index === pages.length - 1
                    )}
                  </View>
                  {pages.length > 1
                    ? smallButton('trash', `Delete page ${index + 1}`, () => onDelete(page.id))
                    : null}
                </View>
              );
            })}
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: theme.backgroundSelected }]}>
            <ThemedText type="small" themeColor="textSecondary">
              Default: {insertDefault === 'top' ? 'Top' : 'Bottom'}
            </ThemedText>
            <View style={styles.footerActions}>
              {(['top', 'bottom'] as const).map((position) => (
                <Pressable
                  key={position}
                  accessibilityRole="button"
                  disabled={!canAddPage}
                  onPress={() => onAddPage(position)}
                  style={({ pressed }) => [
                    styles.footerButton,
                    { borderColor: theme.backgroundSelected },
                    (pressed || !canAddPage) && styles.dimmed,
                  ]}>
                  <ThemedText type="small">+ {position === 'top' ? 'Top' : 'Bottom'}</ThemedText>
                </Pressable>
              ))}
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
  },
  center: {
    flex: 1,
    pointerEvents: 'box-none',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheet: {
    borderRadius: 20,
    overflow: 'hidden',
    boxShadow: '0 20px 48px rgba(0, 0, 0, 0.25)',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  close: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    padding: Spacing.four,
  },
  cell: {
    alignItems: 'center',
    gap: Spacing.one,
    marginBottom: Spacing.two,
  },
  thumb: {
    backgroundColor: PAPER_COLOR,
    borderWidth: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  thumbText: {
    color: PAPER_INK,
  },
  cellFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  pageNumber: {
    minWidth: 18,
    textAlign: 'center',
  },
  smallButton: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dimmed: {
    opacity: 0.35,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerActions: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  footerButton: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
  },
});
