/**
 * Pen vs finger rules for the native drawing surface, kept free of any native module so they
 * can be run on their own. The surface (`components/note-stylus-surface.tsx`) feeds them what
 * gesture-handler reports for each touch.
 */

/** A touch counts as "a pen is in use" for this long after the last stylus event. */
export const PEN_ACTIVE_MS = 10 * 60 * 1000;

let lastPenAt = 0;

/** Remembers that a stylus touched the screen. Shared by every page, so one pen stroke is enough. */
export function markPenSeen(now = Date.now()): void {
  lastPenAt = now;
}

export function isPenActive(now = Date.now()): boolean {
  return lastPenAt > 0 && now - lastPenAt < PEN_ACTIVE_MS;
}

/** Forgets the pen (tests, and when the note screen closes). */
export function resetPenSeen(): void {
  lastPenAt = 0;
}

/**
 * What a touch on the page does:
 * - `draw`: it becomes ink (pen, highlighter, eraser or lasso, whatever tool is in hand);
 * - `scroll`: it scrolls the page list (the list cannot scroll by itself while a tool is in hand);
 * - `ignore`: it does nothing.
 *
 * A stylus always draws. Once a pen has been seen, a finger never draws (palm rejection) and
 * scrolls instead. Before that, one finger draws and two fingers scroll, as without a pen.
 */
export type TouchMode = 'draw' | 'scroll' | 'ignore';

export function decideTouchMode(input: {
  isStylus: boolean;
  pointers: number;
  penActive: boolean;
  canScroll: boolean;
}): TouchMode {
  if (input.isStylus) {
    return 'draw';
  }
  if (input.penActive) {
    return input.canScroll ? 'scroll' : 'ignore';
  }
  if (input.pointers >= 2 && input.canScroll) {
    return 'scroll';
  }
  return 'draw';
}

/** Pressure 0–1 for a point. Fingers and mice report none, so they get the middle value. */
export function pointPressure(isStylus: boolean, reported: number | undefined): number {
  if (!isStylus || typeof reported !== 'number' || !Number.isFinite(reported) || reported <= 0) {
    return 0.5;
  }
  return Math.min(1, reported);
}
