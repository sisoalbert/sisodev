import { type ComponentType } from 'react';
import { View } from 'react-native';

import { isSpenCanvasAvailable } from '@/lib/spen';
import type { ReactNativeSpenLibrary, SpenCanvasViewProps } from '@/lib/spen-types';

function loadNativeSpenCanvas(): ComponentType<SpenCanvasViewProps> | null {
  if (!isSpenCanvasAvailable()) {
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const lib = require('react-native-s-pen') as ReactNativeSpenLibrary;
    return lib.SpenCanvas;
  } catch {
    return null;
  }
}

const NativeSpenCanvas = loadNativeSpenCanvas();

export function SpenCanvasView(props: SpenCanvasViewProps) {
  if (!NativeSpenCanvas) {
    const {
      inkColor: _inkColor,
      minStrokeWidth: _minStrokeWidth,
      maxStrokeWidth: _maxStrokeWidth,
      clearToken: _clearToken,
      onDraw: _onDraw,
      ...viewProps
    } = props;
    return <View {...viewProps} />;
  }

  return <NativeSpenCanvas {...props} />;
}
