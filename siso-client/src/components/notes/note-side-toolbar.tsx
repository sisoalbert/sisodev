import { type ComponentRef, type RefObject, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import {
  FORMAT_ITEMS,
  type FormatAction,
  isFormatActive,
  KEEP_EDITOR_FOCUS,
} from '@/components/notes/format-actions';
import { type InsertActions, InsertMenu } from '@/components/notes/insert-menu';
import { NoteIcon, type NoteIconName } from '@/components/notes/note-icons';
import type { StyleState } from '@/components/notes/rich-page-editor';
import { Pressable } from '@/components/pressable';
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
  /** Formatting at the caret of the page being typed on, to light the format buttons. */
  formatState: StyleState | null;
  orientation?: NoteToolbarOrientation;
  onToolChange: (tool: NoteTool) => void;
  onColorChange: (color: string) => void;
  onOpenSettings: (tool: ConfigurableTool) => void;
  onFormat: (action: FormatAction) => void;
  onUndo: () => void;
  onRedo: () => void;
  /** The Insert (+) menu: sketch, photo and paper. */
  insert: InsertActions;
};

/** Room the Insert menu needs below its top edge before it is moved up to stay on screen. */
const INSERT_MENU_HEIGHT = 340;
const INSERT_MENU_WIDTH = 240;

/** Pen mode: the tools that share the pen's row of the toolbar. */
const INK_TOOLS: { tool: NoteTool; icon: NoteIconName; label: string }[] = [
  { tool: 'highlighter', icon: 'highlighter', label: 'Highlighter' },
  { tool: 'eraser', icon: 'eraser', label: 'Eraser' },
  { tool: 'lasso', icon: 'lasso', label: 'Lasso select' },
];

const isConfigurable = (tool: NoteTool): tool is ConfigurableTool =>
  tool === 'pen' || tool === 'highlighter' || tool === 'eraser';

/**
 * Scrolling state of a toolbar that can be longer than the space it has. Touch screens swipe it;
 * on web there is a button at the end that scrolls it (a mouse has no swipe).
 */
function useOverflowScroll(ref: RefObject<ComponentRef<typeof ScrollView> | null>, horizontal: boolean) {
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const [offset, setOffset] = useState(0);
  const overflow = content > viewport + 1;
  const atEnd = offset + viewport >= content - 2;

  return {
    overflow,
    atEnd,
    onLayout: (event: { nativeEvent: { layout: { width: number; height: number } } }) =>
      setViewport(horizontal ? event.nativeEvent.layout.width : event.nativeEvent.layout.height),
    onContentSizeChange: (width: number, height: number) => setContent(horizontal ? width : height),
    onScroll: (event: { nativeEvent: { contentOffset: { x: number; y: number } } }) =>
      setOffset(horizontal ? event.nativeEvent.contentOffset.x : event.nativeEvent.contentOffset.y),
    /** One step toward the end, or back toward the start once the end has been reached. */
    step: () => {
      const distance = Math.max(80, viewport * 0.7) * (atEnd ? -1 : 1);
      const to = Math.max(0, offset + distance);
      ref.current?.scrollTo(horizontal ? { x: to, animated: true } : { y: to, animated: true });
    },
  };
}

/**
 * The docked tool palette (right edge on wide screens, a scrolling bar below the header on
 * phones). Two modes, picked at the top:
 * - Keyboard: the text format buttons (headings, bold, italic, underline, strikethrough, lists);
 * - Pen: highlighter, eraser, lasso and the quick colours.
 * Insert (+: sketch, photo, paper), undo and redo stay in both. Tapping the selected pen, highlighter or eraser again opens its
 * settings, as in Samsung Notes.
 */
export function NoteSideToolbar({
  tool,
  color,
  swatches,
  canUndo,
  canRedo,
  formatState,
  orientation = 'vertical',
  onToolChange,
  onColorChange,
  onOpenSettings,
  onFormat,
  onUndo,
  onRedo,
  insert,
}: Props) {
  const theme = useTheme();
  const window = useWindowDimensions();
  const isHorizontal = orientation === 'horizontal';
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const insertButtonRef = useRef<ComponentRef<typeof View>>(null);
  const [insertAnchor, setInsertAnchor] = useState<{ top: number; left?: number; right?: number } | null>(
    null
  );

  // The menu opens below the button on the horizontal bar and to its left on the side bar,
  // kept inside the window.
  const openInsertMenu = () => {
    const button = insertButtonRef.current;
    if (!button) {
      return;
    }
    button.measureInWindow((x, y, width, height) => {
      const gap = Spacing.one;
      if (isHorizontal) {
        setInsertAnchor({
          top: y + height + gap,
          left: Math.max(Spacing.two, Math.min(x, window.width - INSERT_MENU_WIDTH - Spacing.two)),
        });
      } else {
        setInsertAnchor({
          top: Math.max(Spacing.two, Math.min(y, window.height - INSERT_MENU_HEIGHT - Spacing.two)),
          right: window.width - x + gap,
        });
      }
    });
  };
  const scroll = useOverflowScroll(scrollRef, isHorizontal);
  const groupStyle = isHorizontal ? styles.groupHorizontal : styles.group;
  const dividerStyle = isHorizontal ? styles.dividerHorizontal : styles.divider;
  const inkMode = tool !== 'keyboard';

  const divider = <View style={[dividerStyle, { backgroundColor: theme.backgroundSelected }]} />;

  const content = (
    <>
      <View accessibilityRole="radiogroup" accessibilityLabel="Mode" style={groupStyle}>
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel="Keyboard"
          accessibilityState={{ selected: !inkMode }}
          onPress={() => onToolChange('keyboard')}
          style={({ pressed }) => [
            styles.toolButton,
            !inkMode && { backgroundColor: theme.backgroundSelected },
            pressed && styles.pressed,
          ]}>
          <NoteIcon name="keyboard" size={18} color={theme.text} />
        </Pressable>
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel="Pen"
          accessibilityHint="Tap again for settings"
          accessibilityState={{ selected: inkMode }}
          onPress={() => (tool === 'pen' ? onOpenSettings('pen') : onToolChange('pen'))}
          onLongPress={() => {
            onToolChange('pen');
            onOpenSettings('pen');
          }}
          style={({ pressed }) => [
            styles.toolButton,
            inkMode && { backgroundColor: theme.backgroundSelected },
            pressed && styles.pressed,
          ]}>
          <NoteIcon name="pen" size={18} color={theme.text} />
          {tool === 'pen' ? <View style={[styles.settingsDot, { backgroundColor: theme.textSecondary }]} /> : null}
        </Pressable>
      </View>

      {divider}

      <View style={groupStyle}>
        <Pressable
          ref={insertButtonRef}
          accessibilityRole="button"
          accessibilityLabel="Insert"
          accessibilityState={{ expanded: insertAnchor !== null }}
          onPress={openInsertMenu}
          style={({ pressed }) => [
            styles.toolButton,
            insertAnchor && { backgroundColor: theme.backgroundSelected },
            pressed && styles.pressed,
          ]}>
          <NoteIcon name="plus" size={18} color={theme.text} />
        </Pressable>
      </View>

      {divider}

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

      {divider}

      {inkMode ? (
        <>
          <View accessibilityRole="radiogroup" accessibilityLabel="Tool" style={groupStyle}>
            {INK_TOOLS.map((item) => {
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

          {divider}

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
                  style={[styles.swatchRing, { borderColor: selected ? theme.textSecondary : 'transparent' }]}>
                  <View style={[styles.swatch, { backgroundColor: ink.value }]} />
                </Pressable>
              );
            })}
          </View>
        </>
      ) : (
        <View accessibilityLabel="Format" style={groupStyle}>
          {FORMAT_ITEMS.map((item) => {
            const active = isFormatActive(formatState, item.action);
            return (
              <Pressable
                key={item.action}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                accessibilityState={{ selected: active }}
                {...KEEP_EDITOR_FOCUS}
                onPress={() => onFormat(item.action)}
                style={({ pressed }) => [
                  styles.toolButton,
                  active && { backgroundColor: theme.text },
                  pressed && styles.pressed,
                ]}>
                {item.icon ? (
                  <NoteIcon name={item.icon} size={18} color={active ? theme.background : theme.text} />
                ) : (
                  <Text style={[styles.glyph, item.glyphStyle, { color: active ? theme.background : theme.text }]}>
                    {item.glyph}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      )}
    </>
  );

  // A mouse cannot swipe, so on web a button at the end scrolls the bar when it overflows.
  const scrollButton =
    Platform.OS === 'web' && scroll.overflow ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={scroll.atEnd ? 'Scroll toolbar back' : 'Scroll toolbar'}
        onPress={scroll.step}
        style={({ pressed }) => [
          styles.scrollButton,
          isHorizontal ? styles.scrollButtonHorizontal : styles.scrollButtonVertical,
          { borderColor: theme.backgroundSelected },
          pressed && styles.pressed,
        ]}>
        <NoteIcon
          name={isHorizontal ? (scroll.atEnd ? 'back' : 'right') : scroll.atEnd ? 'up' : 'down'}
          size={16}
          color={theme.textSecondary}
        />
      </Pressable>
    ) : null;

  const insertMenu = (
    <InsertMenu
      {...insert}
      visible={insertAnchor !== null}
      onClose={() => setInsertAnchor(null)}
      top={insertAnchor?.top ?? 0}
      left={insertAnchor?.left}
      right={insertAnchor?.right}
    />
  );

  if (isHorizontal) {
    return (
      <View style={[styles.barHorizontal, { backgroundColor: theme.background, borderBottomColor: theme.backgroundSelected }]}>
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          style={styles.fill}
          contentContainerStyle={styles.scrollContent}
          scrollEventThrottle={16}
          onLayout={scroll.onLayout}
          onContentSizeChange={scroll.onContentSizeChange}
          onScroll={scroll.onScroll}>
          {content}
        </ScrollView>
        {scrollButton}
        {insertMenu}
      </View>
    );
  }

  return (
    <View style={[styles.bar, { backgroundColor: theme.background, borderLeftColor: theme.backgroundSelected }]}>
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="always"
        style={styles.fill}
        contentContainerStyle={styles.barContent}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onLayout={scroll.onLayout}
        onContentSizeChange={scroll.onContentSizeChange}
        onScroll={scroll.onScroll}>
        {content}
      </ScrollView>
      {scrollButton}
      {insertMenu}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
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
    flexDirection: 'row',
    alignItems: 'center',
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
  glyph: {
    fontSize: 14,
    fontWeight: '700',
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
  scrollButton: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollButtonVertical: {
    width: SIDE_TOOLBAR_WIDTH,
    height: 32,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  scrollButtonHorizontal: {
    width: 32,
    height: SIDE_TOOLBAR_WIDTH,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  disabled: {
    opacity: 0.35,
  },
  pressed: {
    opacity: 0.6,
  },
});
