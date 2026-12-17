import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  GestureDetector,
  PointerType,
  useHoverGesture,
  usePanGesture,
  useSimultaneousGestures,
} from 'react-native-gesture-handler';

import type { PanScrollPhase } from '@/components/note-sketch-pad.types';
import {
  decideTouchMode,
  isPenActive,
  markPenSeen,
  pointPressure,
  type TouchMode,
} from '@/lib/stylus-input';

type Props = {
  /** Start a stroke (or erase, or lasso) at a pixel position inside the page. */
  begin: (x: number, y: number, pressure: number) => void;
  move: (x: number, y: number, pressure: number) => void;
  end: () => void;
  /** Drop the gesture without changing the ink. */
  cancel: () => void;
  onActivate?: () => void;
  /** Set while the list cannot scroll by itself; fingers then scroll through this. */
  onPanScroll?: (phase: PanScrollPhase, dy: number) => void;
  /** Diameter in pixels of the ring shown while the stylus hovers; `null` shows none. */
  cursorSize: number | null;
};

/**
 * The input layer of one page on iOS and on Android phones and tablets that are not Samsung
 * (Samsung keeps the native S Pen canvas, which also sees the eraser end of the pen). It sits
 * on gesture-handler, which reports for every touch what drew it and, for a stylus, its
 * pressure:
 * - a stylus always draws, with real pressure, and shows a ring under the pen while it hovers
 *   (Apple Pencil hover, S Pen and other Android styluses);
 * - once a pen has been seen, a finger never draws (a resting palm does nothing) and scrolls
 *   the list instead;
 * - before that, one finger draws and two fingers scroll, as they always did.
 * The rules live in `lib/stylus-input.ts`.
 */
export function NoteStylusSurface({ begin, move, end, cancel, onActivate, onPanScroll, cursorSize }: Props) {
  const mode = useRef<TouchMode | null>(null);
  /** Vertical translation where scrolling started, so a stroke turned into a scroll does not jump. */
  const scrollFrom = useRef(0);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const canScroll = onPanScroll !== undefined;

  const pan = usePanGesture({
    minDistance: 0,
    minPointers: 1,
    maxPointers: 2,
    runOnJS: true,
    onBegin: (event) => {
      const isStylus = event.pointerType === PointerType.STYLUS;
      if (isStylus) {
        markPenSeen();
        setCursor(null);
      }
      onActivate?.();
      const next = decideTouchMode({
        isStylus,
        pointers: event.numberOfPointers,
        penActive: isPenActive(),
        canScroll,
      });
      mode.current = next;
      if (next === 'draw') {
        begin(event.x, event.y, pointPressure(isStylus, event.stylusData?.pressure));
      } else if (next === 'scroll') {
        scrollFrom.current = 0;
        onPanScroll?.('start', 0);
      }
    },
    onUpdate: (event) => {
      const isStylus = event.pointerType === PointerType.STYLUS;
      if (mode.current === 'draw' && !isStylus && event.numberOfPointers >= 2 && canScroll) {
        // A second finger joined: the first one was the start of a scroll, not ink.
        cancel();
        mode.current = 'scroll';
        scrollFrom.current = event.translationY;
        onPanScroll?.('start', 0);
        return;
      }
      if (mode.current === 'draw') {
        move(event.x, event.y, pointPressure(isStylus, event.stylusData?.pressure));
      } else if (mode.current === 'scroll') {
        onPanScroll?.('move', event.translationY - scrollFrom.current);
      }
    },
    onFinalize: (event) => {
      const current = mode.current;
      mode.current = null;
      if (current === 'draw') {
        if (event.canceled) {
          cancel();
        } else {
          end();
        }
      } else if (current === 'scroll') {
        onPanScroll?.('end', 0);
      }
    },
  });

  const hover = useHoverGesture({
    runOnJS: true,
    onUpdate: (event) => {
      if (event.pointerType === PointerType.STYLUS) {
        setCursor({ x: event.x, y: event.y });
      }
    },
    onFinalize: () => setCursor(null),
  });

  const gesture = useSimultaneousGestures(pan, hover);

  return (
    <GestureDetector gesture={gesture}>
      <View style={StyleSheet.absoluteFill}>
        {cursor && cursorSize !== null ? (
          <View
            style={[
              styles.ring,
              {
                width: cursorSize,
                height: cursorSize,
                borderRadius: cursorSize / 2,
                left: cursor.x - cursorSize / 2,
                top: cursor.y - cursorSize / 2,
              },
            ]}
          />
        ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  ring: {
    position: 'absolute',
    borderWidth: 1,
    borderColor: 'rgba(37, 99, 235, 0.9)',
    backgroundColor: 'rgba(37, 99, 235, 0.12)',
    pointerEvents: 'none',
  },
});
