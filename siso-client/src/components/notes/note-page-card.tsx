import { type ComponentRef, type Ref, useState } from 'react';
import { type LayoutChangeEvent, Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import { NoteSketchPad } from '@/components/note-sketch-pad';
import type { NoteTool } from '@/components/notes/note-side-toolbar';
import { Fonts, WebNoOutlineStyle } from '@/constants/theme';
import type { NoteEngine } from '@/hooks/use-note-engine';
import {
  MAX_PAGE_TEXT_LENGTH,
  type NotePage,
  PAGE_HEIGHT,
  PAGE_PADDING,
  PAGE_WIDTH,
  type Stroke,
  TEXT_FONT_SIZE,
  TEXT_LINE_HEIGHT,
} from '@/lib/canvas-note';

export const PAPER_COLOR = '#FFFFFF';
export const PAPER_INK = '#111111';

type Props = {
  page: NotePage;
  index: number;
  total: number;
  /** Page width in pixels. */
  width: number;
  tool: NoteTool;
  color: string;
  readMode: boolean;
  engine: NoteEngine;
  active: boolean;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  onTextChange: (pageId: string, text: string) => void;
  onStrokeComplete: (pageId: string, stroke: Stroke) => void;
  onErase: (pageId: string, strokeIds: ReadonlySet<string>) => void;
  onActivate: (pageId: string) => void;
  onLayout?: (pageId: string, event: LayoutChangeEvent) => void;
};

function lowestInk(strokes: readonly Stroke[]): number {
  let max = 0;
  for (const stroke of strokes) {
    for (const point of stroke.points) {
      if (point[1] > max) {
        max = point[1];
      }
    }
  }
  return max;
}

/**
 * One sheet of paper: the keyboard text layer below, the ink layer on top, and a `n/N` counter.
 * Everything scales with the page width, so text and ink keep their positions on any screen.
 * A page is A4 (1 : 1.414) and grows taller when its text or ink runs past the bottom.
 */
export function NotePageCard({
  page,
  index,
  total,
  width,
  tool,
  color,
  readMode,
  engine,
  active,
  inputRef,
  onTextChange,
  onStrokeComplete,
  onErase,
  onActivate,
  onLayout,
}: Props) {
  const scale = width / PAGE_WIDTH;
  const padding = PAGE_PADDING * scale;
  const minTextHeight = PAGE_HEIGHT * scale - padding * 2;
  const [contentHeight, setContentHeight] = useState(0);

  const textHeight = Math.max(minTextHeight, contentHeight);
  const height = Math.max(textHeight + padding * 2, (lowestInk(page.strokes) + PAGE_PADDING) * scale);

  const typing = tool === 'keyboard' && !readMode;
  const inkTool = readMode || tool === 'keyboard' ? null : tool;

  return (
    <View
      onLayout={onLayout ? (event) => onLayout(page.id, event) : undefined}
      onTouchStart={() => onActivate(page.id)}
      style={[
        styles.page,
        { width, height },
        active && total > 1 && !readMode && styles.activePage,
      ]}>
      <TextInput
        ref={inputRef}
        accessibilityLabel={`Page ${index + 1} text`}
        value={page.text}
        onChangeText={(text) => onTextChange(page.id, text)}
        onFocus={() => onActivate(page.id)}
        onContentSizeChange={(event) => setContentHeight(event.nativeEvent.contentSize.height)}
        editable={!readMode}
        multiline
        scrollEnabled={false}
        maxLength={MAX_PAGE_TEXT_LENGTH}
        textAlignVertical="top"
        placeholder={index === 0 && typing ? 'Start writing…' : undefined}
        placeholderTextColor="#9E9E9E"
        style={[
          styles.text,
          {
            top: padding,
            left: padding,
            right: padding,
            height: textHeight,
            fontSize: TEXT_FONT_SIZE * scale,
            lineHeight: TEXT_LINE_HEIGHT * scale,
            pointerEvents: typing ? 'auto' : 'none',
          },
        ]}
      />

      <NoteSketchPad
        strokes={page.strokes}
        width={width}
        height={height}
        tool={inkTool}
        color={color}
        engine={engine}
        onStrokeComplete={(stroke) => onStrokeComplete(page.id, stroke)}
        onErase={(ids) => onErase(page.id, ids)}
        onActivate={() => onActivate(page.id)}
      />

      <Text style={styles.counter}>
        {index + 1}/{total}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    backgroundColor: PAPER_COLOR,
    overflow: 'hidden',
    boxShadow: '0 1px 4px rgba(0, 0, 0, 0.08)',
  },
  activePage: {
    outlineColor: '#C7CBD1',
    outlineWidth: 1,
    outlineStyle: 'solid',
  },
  text: {
    position: 'absolute',
    color: PAPER_INK,
    fontFamily: Platform.OS === 'web' ? Fonts.sans : undefined,
    padding: 0,
    ...WebNoOutlineStyle,
  },
  counter: {
    position: 'absolute',
    right: 14,
    bottom: 10,
    fontSize: 12,
    color: '#9E9E9E',
    pointerEvents: 'none',
  },
});
