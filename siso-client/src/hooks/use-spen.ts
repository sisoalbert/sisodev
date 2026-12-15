import { useEffect, useRef, useState } from 'react';

import {
  getSpenInsertionState,
  isSpenCanvasAvailable,
  isSpenModuleAvailable,
  isSpenSupported,
  type SpenConnectionState,
  type SpenInsertionState,
  subscribeSpenConnectionState,
  subscribeSpenEvents,
  subscribeSpenInsertionState,
} from '@/lib/spen';

export type UseSpenOptions = {
  enabled?: boolean;
  onPenDetached?: () => void;
  onButtonPress?: () => void;
};

export type SpenStatus = {
  isCanvasAvailable: boolean;
  isModuleAvailable: boolean;
  isSupported: boolean;
  insertionState: SpenInsertionState;
  connectionState: SpenConnectionState;
};

export function useSpen(options: UseSpenOptions = {}): SpenStatus {
  const { enabled = true, onPenDetached, onButtonPress } = options;

  const isCanvasAvailable = isSpenCanvasAvailable();
  const isModuleAvailable = isSpenModuleAvailable();

  const [isSupported, setIsSupported] = useState(false);
  const [insertionState, setInsertionState] = useState<SpenInsertionState>('unknown');
  const [connectionState, setConnectionState] = useState<SpenConnectionState>('unknown');

  const onPenDetachedRef = useRef(onPenDetached);
  const onButtonPressRef = useRef(onButtonPress);

  useEffect(() => {
    onPenDetachedRef.current = onPenDetached;
    onButtonPressRef.current = onButtonPress;
  });

  useEffect(() => {
    if (!enabled || !isModuleAvailable) {
      return;
    }

    let cancelled = false;

    void isSpenSupported().then((supported) => {
      if (!cancelled) {
        setIsSupported(supported);
      }
    });

    void getSpenInsertionState().then((state) => {
      if (!cancelled) {
        setInsertionState(state);
      }
    });

    const removeInsertion = subscribeSpenInsertionState((state) => {
      setInsertionState(state);
      if (state === 'detached') {
        onPenDetachedRef.current?.();
      }
    });

    const removeConnection = subscribeSpenConnectionState((state) => {
      setConnectionState(state);
    });

    const removeEvents = subscribeSpenEvents((event) => {
      if (event.name === 'spen-button' && event.action === 'down') {
        onButtonPressRef.current?.();
      }
    });

    return () => {
      cancelled = true;
      removeInsertion();
      removeConnection();
      removeEvents();
    };
  }, [enabled, isModuleAvailable]);

  return {
    isCanvasAvailable,
    isModuleAvailable,
    isSupported,
    insertionState,
    connectionState,
  };
}
