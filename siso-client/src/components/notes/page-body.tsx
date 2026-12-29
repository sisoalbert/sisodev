import { type ComponentRef, useEffect, useMemo, useRef } from 'react';
import { View } from 'react-native';

import type { Brush, EraserSettings, SketchTool } from '@/components/note-sketch-pad';
import type { PanScrollPhase } from '@/components/note-sketch-pad.types';
import {
  type PageEditorInstance,
  RichPageEditor,
  type StyleState,
} from '@/components/notes/rich-page-editor';
import { ImageBlock, type ImageActions } from '@/components/notes/image-block';
import { ReadOnlyText } from '@/components/notes/read-only-text';
import { SketchBlock, type SketchActions } from '@/components/notes/sketch-block';
import type { NoteEngine } from '@/hooks/use-note-engine';
import {
  type InkBlock,
  type NotePage,
  PAGE_HEIGHT,
  PAGE_PADDING,
  TEXT_FONT_SIZE,
} from '@/lib/canvas-note';
import type { AssetRef } from '@/lib/note-assets';
import type { TailEditor } from '@/lib/page-flow';
import { joinSegments, type Segment, splitSegments } from '@/lib/sketch-blocks';

/**
 * Stable keys of the text segments, in order: a text segment is named after the sketch above it
 * (`start` for the first), so inserting a sketch above an editor does not change its key.
 */
function textKeys(segments: readonly Segment[]): string[] {
  const keys: string[] = [];
  let previous = 'start';
  for (const segment of segments) {
    if (segment.kind !== 'text') {
      previous = segment.id;
    } else {
      keys.push(`text-after-${previous}`);
    }
  }
  return keys;
}

/** What the formatting bar and the Insert menu need from a page's editors. */
export type PageEditorHandle = Pick<
  PageEditorInstance,
  | 'focus'
  | 'toggleBold'
  | 'toggleItalic'
  | 'toggleUnderline'
  | 'toggleStrikethrough'
  | 'toggleHeading'
  | 'toggleUnorderedList'
  | 'toggleOrderedList'
  | 'selection'
  | 'applyLink'
  | 'editLink'
  | 'unlink'
  | 'insertText'
> & {
  /** Which text segment (0-based, among the text segments) was typed in last. */
  focusedTextIndex: () => number;
  /** The page's last text editor, whose end is what runs onto the next page. */
  tail: () => TailEditor | null;
  setTail: (markdown: string, onLate?: (text: string) => void) => void;
  /** Measures how far the page's text runs past the bottom right now, in page units. */
  measureOverflow: (done: (units: number) => void) => void;
  /** The caret, when one of the page's editors has the focus. */
  caret: () => { textIndex: number; offset: number } | null;
  /** Puts the caret in text segment `textIndex` at `offset`. */
  focusTextAt: (textIndex: number, offset: number) => void;
};

type Props = {
  page: NotePage;
  inks: Record<string, InkBlock>;
  assets: Record<string, AssetRef>;
  /** Width in pixels of the text column. */
  contentWidth: number;
  fontSize: number;
  lineHeight: number;
  color: string;
  typing: boolean;
  readMode: boolean;
  /** Show the "Start writing…" hint (first page, keyboard tool). */
  showPlaceholder: boolean;
  blockTool: SketchTool | null;
  brush: Brush;
  eraser: EraserSettings;
  autoShape: boolean;
  engine: NoteEngine;
  skia: boolean;
  sketch: SketchActions;
  image: ImageActions;
  onMarkdownChange: (pageId: string, markdown: string) => void;
  onFormatState: (pageId: string, state: StyleState) => void;
  onEditorReady: (pageId: string, handle: PageEditorHandle | null) => void;
  onActivate: () => void;
  onBackspaceAtStart: (pageId: string) => boolean;
  onPanScroll?: (phase: PanScrollPhase, dy: number) => void;
};

/**
 * The text column of one page: the page's Markdown split at its sketch lines into rich text
 * editors, sketch blocks and photos, top to bottom (see `lib/sketch-blocks.ts`). Each editor owns its
 * stretch of text; an edit rebuilds the whole page Markdown from the latest segments. The last
 * editor grows to fill the page, so tapping empty paper below the text still types.
 */
export function PageBody({
  page,
  inks,
  assets,
  contentWidth,
  fontSize,
  lineHeight,
  color,
  typing,
  readMode,
  showPlaceholder,
  blockTool,
  brush,
  eraser,
  autoShape,
  engine,
  skia,
  sketch,
  image,
  onMarkdownChange,
  onFormatState,
  onEditorReady,
  onActivate,
  onBackspaceAtStart,
  onPanScroll,
}: Props) {
  const segments = useMemo(() => splitSegments(page.markdown), [page.markdown]);
  const column = useRef<ComponentRef<typeof View>>(null);
  const scale = useRef(1);
  useEffect(() => {
    scale.current = fontSize / TEXT_FONT_SIZE;
  }, [fontSize]);
  const latest = useRef(page.markdown);
  useEffect(() => {
    latest.current = page.markdown;
  }, [page.markdown]);

  const editors = useRef(new Map<string, PageEditorInstance>());
  const focused = useRef('text-after-start');
  const pageId = page.id;

  const handle = useMemo<PageEditorHandle>(() => {
    const current = () =>
      editors.current.get(focused.current) ?? editors.current.get(textKeys(splitSegments(latest.current))[0]);
    const last = () => editors.current.get(textKeys(splitSegments(latest.current)).at(-1) ?? '');
    return {
      focus: () => current()?.focus(),
      toggleBold: () => current()?.toggleBold(),
      toggleItalic: () => current()?.toggleItalic(),
      toggleUnderline: () => current()?.toggleUnderline(),
      toggleStrikethrough: () => current()?.toggleStrikethrough(),
      toggleHeading: (level) => current()?.toggleHeading(level),
      toggleUnorderedList: () => current()?.toggleUnorderedList(),
      toggleOrderedList: () => current()?.toggleOrderedList(),
      selection: () => current()?.selection() ?? { hasSelection: false, text: '' },
      applyLink: async (link) => current()?.applyLink(link),
      editLink: async (oldUrl, newUrl) => current()?.editLink(oldUrl, newUrl),
      unlink: async (oldUrl) => current()?.unlink(oldUrl),
      insertText: (text) => current()?.insertText(text),
      tail: () => last()?.content() ?? null,
      setTail: (markdown, onLate) => last()?.setContent(markdown, onLate),
      measureOverflow: (done) =>
        column.current?.measure((_x, _y, _width, height) =>
          done(Math.max(0, height / scale.current - (PAGE_HEIGHT - PAGE_PADDING * 2)))
        ),
      caret: () => {
        const keys = textKeys(splitSegments(latest.current));
        for (const [textIndex, key] of keys.entries()) {
          const offset = editors.current.get(key)?.content().caret ?? null;
          if (offset !== null) {
            return { textIndex, offset };
          }
        }
        return null;
      },
      focusTextAt: (textIndex, offset) => {
        const key = textKeys(splitSegments(latest.current))[textIndex];
        const editor = editors.current.get(key);
        if (editor) {
          focused.current = key;
          editor.focus();
          editor.setSelection(offset, offset);
        }
      },
      focusedTextIndex: () => {
        const index = textKeys(splitSegments(latest.current)).indexOf(focused.current);
        return index < 0 ? 0 : index;
      },
    };
  }, []);
  useEffect(() => {
    onEditorReady(pageId, handle);
    return () => onEditorReady(pageId, null);
  }, [onEditorReady, pageId, handle]);

  const changeText = (textIndex: number, text: string) => {
    const current = splitSegments(latest.current);
    let seen = -1;
    for (let i = 0; i < current.length; i += 1) {
      const segment = current[i];
      if (segment.kind === 'text') {
        seen += 1;
        if (seen === textIndex) {
          current[i] = { kind: 'text', text };
          break;
        }
      }
    }
    const next = joinSegments(current);
    latest.current = next;
    onMarkdownChange(pageId, next);
  };

  const keys = textKeys(segments);
  const lastText = segments.reduce((last, segment, i) => (segment.kind === 'text' ? i : last), -1);
  /** Position of each text segment among the text segments (undefined for sketches). */
  const textIndexes = segments.map((_, i) => segments.slice(0, i).filter((s) => s.kind === 'text').length);

  return (
    <View ref={column} collapsable={false} style={{ flexGrow: 1 }}>
      {segments.map((segment, i) => {
        if (segment.kind === 'image') {
          const asset = assets[segment.id];
          // A pointer to a photo this note does not list (older app, damaged data): skip it.
          return asset ? (
            <ImageBlock
              key={`image-${segment.id}`}
              pageId={pageId}
              asset={asset}
              width={contentWidth}
              readMode={readMode}
              actions={image}
            />
          ) : null;
        }
        if (segment.kind === 'sketch') {
          const block = inks[segment.id];
          // A pointer to a sketch this note does not hold (older app, damaged data): skip it.
          return block ? (
            <SketchBlock
              key={`sketch-${segment.id}`}
              pageId={pageId}
              block={block}
              width={contentWidth}
              tool={blockTool}
              brush={brush}
              eraser={eraser}
              autoShape={autoShape}
              engine={engine}
              skia={skia}
              readMode={readMode}
              actions={sketch}
              onActivate={onActivate}
              onPanScroll={onPanScroll}
            />
          ) : null;
        }
        const index = textIndexes[i];
        const key = keys[index];
        const isLast = i === lastText;
        return (
          // Keyed by the sketch above it, so adding a sketch does not remount the editors after it.
          <View
            key={key}
            pointerEvents={typing || readMode ? 'auto' : 'none'}
            style={{ flexGrow: isLast ? 1 : 0 }}>
            {readMode ? (
              // Reading mode draws the Markdown read-only, so links can be tapped.
              <ReadOnlyText
                markdown={segment.text}
                fontSize={fontSize}
                lineHeight={lineHeight}
                color={color}
              />
            ) : (
            <RichPageEditor
              markdown={segment.text}
              onChangeMarkdown={(text) => changeText(index, text)}
              onChangeState={(state) => onFormatState(pageId, state)}
              onFocus={() => {
                focused.current = key;
                onActivate();
              }}
              onBackspaceAtStart={index === 0 ? () => onBackspaceAtStart(pageId) : undefined}
              onReady={(editor) => {
                if (editor) {
                  editors.current.set(key, editor);
                } else {
                  editors.current.delete(key);
                }
              }}
              editable={!readMode}
              placeholder={showPlaceholder && segments.length === 1 ? 'Start writing…' : undefined}
              fontSize={fontSize}
              lineHeight={lineHeight}
              color={color}
              style={{ flexGrow: 1, minHeight: lineHeight }}
            />
            )}
          </View>
        );
      })}
    </View>
  );
}
