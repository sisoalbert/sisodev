import { type RefObject, useCallback, useEffect, useRef } from 'react';

import type { NotePageListHandle } from '@/components/notes/note-page-list';
import { type CanvasNotePayload, TEXT_LINE_HEIGHT } from '@/lib/canvas-note';
import {
  type CaretTarget,
  flowPage,
  joinContinuedPages,
  joinWithPrevious,
  OVERFLOW_TOLERANCE,
} from '@/lib/page-flow';
import { splitSegments } from '@/lib/sketch-blocks';

/** Lets a page that is changing quickly settle between passes. */
const PASS_INTERVAL_MS = 120;
/**
 * A pass waits for the page to be measured again after the one before. A page that got as much
 * text as it passed on keeps its height and is not measured, so after this the old value holds.
 */
const MEASURE_TIMEOUT_MS = 600;
/** Phones report focus a moment after it moves; until then the caret is where it was sent. */
const FOCUS_DELAY_MS = 600;
/** Leaving reading mode swaps every page's text view for an editor, which then has to measure. */
const SETTLE_MS = 350;
/** A page this much too tall before an edit was long already: only "Fit text to pages" splits it. */
const LONG_PAGE = TEXT_LINE_HEIGHT * 3;

type Options = {
  doc: CanvasNotePayload;
  docRef: RefObject<CanvasNotePayload>;
  listRef: RefObject<NotePageListHandle | null>;
  /** `flow` edits belong to the typing that caused them; `edit` is an undo step of its own. */
  change: (
    pageId: string | null,
    update: (current: CanvasNotePayload) => CanvasNotePayload,
    kind: 'edit' | 'flow'
  ) => void;
  onCaretPage: (pageId: string) => void;
};

/**
 * Moves text that runs past the bottom of a page to the next one while the note is being edited
 * (rules in `lib/page-flow.ts`). Only pages edited on this device are touched, so opening a note
 * never changes it.
 */
export function usePageFlow({ doc, docRef, listRef, change, onCaretPage }: Options) {
  /** How far each page's text runs past the bottom, in page units. */
  const overflow = useRef(new Map<string, number>());
  const managed = useRef(new Set<string>());
  /** Pages whose text just moved away and whose new height is not known yet. */
  const unmeasured = useRef(new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const lastPass = useRef(new Map<string, number>());
  /** `schedule`, for `pass` to call (each needs the other). */
  const recheck = useRef<(pageId: string) => void>(() => {});
  const pendingCaret = useRef<CaretTarget | null>(null);
  const sentCaret = useRef<{ caret: CaretTarget; at: number } | null>(null);

  const placeCaret = useCallback(
    (caret: CaretTarget) => {
      pendingCaret.current = caret;
      sentCaret.current = { caret, at: Date.now() };
      onCaretPage(caret.pageId);
    },
    [onCaretPage]
  );

  // Runs after the pages' own effects, so a new page's editor exists and an old one has its text.
  useEffect(() => {
    const caret = pendingCaret.current;
    if (caret) {
      pendingCaret.current = null;
      listRef.current?.focusTextAt(caret);
    }
  }, [doc, listRef]);

  /** The caret on a page: what its editor says, or where it was sent a moment ago. */
  const caretOn = useCallback(
    (pageId: string): CaretTarget | null => {
      const caret = listRef.current?.getEditor(pageId)?.caret();
      if (caret) {
        return { pageId, ...caret };
      }
      const sent = sentCaret.current;
      return sent && sent.caret.pageId === pageId && Date.now() - sent.at < FOCUS_DELAY_MS ? sent.caret : null;
    },
    [listRef]
  );

  const flow = useCallback(
    (pageId: string) => {
      lastPass.current.set(pageId, Date.now());
      const editor = listRef.current?.getEditor(pageId);
      const tail = editor?.tail() ?? null;
      const at = caretOn(pageId);
      const lastText = splitSegments(
        docRef.current.pages.find((page) => page.id === pageId)?.markdown ?? ''
      ).filter((segment) => segment.kind === 'text').length - 1;
      const result = flowPage(
        docRef.current,
        pageId,
        overflow.current.get(pageId) ?? 0,
        tail && { ...tail, caret: at?.textIndex === lastText ? at.offset : null }
      );
      if (!tail || !result) {
        return;
      }
      managed.current.add(result.targetId);
      unmeasured.current.add(pageId);
      const { caret } = result;
      // Text added above a caret on the next page pushes that caret down.
      const waiting = caret ? null : caretOn(result.targetId);
      editor?.setTail(
        result.kept,
        // Letters typed while the caret was on its way belong after it.
        caret ? (text) => listRef.current?.getEditor(caret.pageId)?.insertText(text) : undefined
      );
      if (caret) {
        placeCaret(caret);
      } else if (waiting) {
        placeCaret(result.shift(waiting));
      }
      change(pageId, () => result.doc, 'flow');
      recheck.current(pageId);
    },
    [caretOn, change, docRef, listRef, placeCaret]
  );

  /** Reads the page's real height first: a slow device can report a change long after it happened. */
  const pass = useCallback(
    (pageId: string) => {
      listRef.current?.getEditor(pageId)?.measureOverflow((units) => {
        overflow.current.set(pageId, units);
        if (managed.current.has(pageId)) {
          flow(pageId);
        }
      });
    },
    [flow, listRef]
  );

  const schedule = useCallback(
    (pageId: string, delay = 0) => {
      if (
        timers.current.has(pageId) ||
        !managed.current.has(pageId) ||
        (delay === 0 && (overflow.current.get(pageId) ?? 0) <= OVERFLOW_TOLERANCE)
      ) {
        return;
      }
      const since = Date.now() - (lastPass.current.get(pageId) ?? 0);
      const interval = unmeasured.current.has(pageId) ? MEASURE_TIMEOUT_MS : PASS_INTERVAL_MS;
      const timer = setTimeout(() => {
        timers.current.delete(pageId);
        if (managed.current.has(pageId)) {
          pass(pageId);
        }
      }, Math.max(delay, interval - since, 0));
      timers.current.set(pageId, timer);
    },
    [pass]
  );

  useEffect(() => {
    recheck.current = schedule;
  }, [schedule]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => clearTimeout(timer));
  }, []);

  /** The page's text was measured. */
  const onOverflow = useCallback(
    (pageId: string, units: number) => {
      overflow.current.set(pageId, units);
      if (unmeasured.current.delete(pageId)) {
        // The new height is here: no need to wait for the timeout.
        clearTimeout(timers.current.get(pageId));
        timers.current.delete(pageId);
      }
      schedule(pageId);
    },
    [schedule]
  );

  /** The page's text was edited here (call it before the new height is known). */
  const onEdited = useCallback(
    (pageId: string) => {
      if ((overflow.current.get(pageId) ?? 0) <= LONG_PAGE) {
        managed.current.add(pageId);
      }
      schedule(pageId);
    },
    [schedule]
  );

  /** After undo or redo the document is left exactly as it was, until the next edit. */
  const release = useCallback(() => {
    managed.current.clear();
    unmeasured.current.clear();
    timers.current.forEach((timer) => clearTimeout(timer));
    timers.current.clear();
    pendingCaret.current = null;
    sentCaret.current = null;
  }, []);

  /** Backspace at the very start of a page. Returns whether it joined the page above. */
  const onBackspaceAtStart = useCallback(
    (pageId: string) => {
      const pages = docRef.current.pages;
      const previous = pages[pages.findIndex((page) => page.id === pageId) - 1];
      const tail = previous && listRef.current?.getEditor(previous.id)?.tail();
      const result = tail ? joinWithPrevious(docRef.current, pageId, tail.text.replace(/\n+$/, '')) : null;
      if (!result) {
        return false;
      }
      managed.current.add(previous.id);
      placeCaret(result.caret);
      change(previous.id, () => result.doc, 'edit');
      return true;
    },
    [change, docRef, listRef, placeCaret]
  );

  /** "Fit text to pages": closes gaps between continued pages and splits every page that is too long. */
  const fitAll = useCallback(() => {
    // Always a new object, so the split that follows can be undone.
    change(null, (current) => ({ ...joinContinuedPages(current) }), 'edit');
    for (const page of docRef.current.pages) {
      managed.current.add(page.id);
      schedule(page.id, SETTLE_MS);
    }
  }, [change, docRef, schedule]);

  return { onOverflow, onEdited, onBackspaceAtStart, release, fitAll };
}
