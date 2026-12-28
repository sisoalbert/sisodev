import { StyleSheet, View } from 'react-native';

import { MenuDivider, MenuItem, PopoverMenu } from '@/components/notes/popover-menu';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { PageInsertPosition } from '@/lib/canvas-note';

/** What the Insert (+) menu can do; the editor screen supplies these. */
export type InsertActions = {
  insertDefault: PageInsertPosition;
  canAddPage: boolean;
  onAddPage: (position: PageInsertPosition) => void;
  /** Insert a sketch block into the page being edited. */
  onInsertSketch: () => void;
  /** Pick a photo and insert it into the page being edited. */
  onInsertImage: () => void;
  onSetInsertDefault: (position: PageInsertPosition) => void;
};

type Props = InsertActions & {
  visible: boolean;
  onClose: () => void;
  top: number;
  left?: number;
  right?: number;
};

/** The Insert menu: sketch, photo, and adding paper on top or at the bottom. */
export function InsertMenu({ visible, onClose, top, left, right, ...actions }: Props) {
  const theme = useTheme();
  const run = (action: () => void) => {
    action();
    onClose();
  };

  return (
    <PopoverMenu visible={visible} onClose={onClose} top={top} left={left} right={right}>
      <MenuItem icon="pen" label="Sketch" onPress={() => run(actions.onInsertSketch)} />
      <MenuItem icon="image" label="Photo" onPress={() => run(actions.onInsertImage)} />
      <MenuDivider />
      <MenuItem
        icon="plus"
        label="Add page"
        disabled={!actions.canAddPage}
        onPress={() => run(() => actions.onAddPage(actions.insertDefault))}
        trailing={
          <View style={[styles.badge, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.badgeText}>
              {actions.insertDefault === 'top' ? 'Top' : 'Bottom'}
            </ThemedText>
          </View>
        }
      />
      <MenuItem
        icon="up"
        label="Add paper on top"
        disabled={!actions.canAddPage}
        onPress={() => run(() => actions.onAddPage('top'))}
      />
      <MenuItem
        icon="down"
        label="Add paper at bottom"
        disabled={!actions.canAddPage}
        onPress={() => run(() => actions.onAddPage('bottom'))}
      />
      <MenuDivider />
      <View style={styles.defaultBlock}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
          NEW PAPER GOES TO
        </ThemedText>
        <View style={styles.segment}>
          {(['top', 'bottom'] as const).map((position) => {
            const selected = actions.insertDefault === position;
            return (
              <Pressable
                key={position}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => actions.onSetInsertDefault(position)}
                style={[
                  styles.segmentButton,
                  { borderColor: selected ? theme.text : theme.backgroundSelected },
                  selected && { backgroundColor: theme.text },
                ]}>
                <ThemedText type="smallBold" style={{ color: selected ? theme.background : theme.text }}>
                  {position === 'top' ? 'Top' : 'Bottom'}
                </ThemedText>
              </Pressable>
            );
          })}
        </View>
      </View>
    </PopoverMenu>
  );
}

const styles = StyleSheet.create({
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
