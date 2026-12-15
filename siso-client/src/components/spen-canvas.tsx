import { View } from 'react-native';

import type { SpenCanvasViewProps } from '@/lib/spen-types';

export function SpenCanvasView({
  inkColor: _inkColor,
  minStrokeWidth: _minStrokeWidth,
  maxStrokeWidth: _maxStrokeWidth,
  clearToken: _clearToken,
  onDraw: _onDraw,
  ...viewProps
}: SpenCanvasViewProps) {
  return <View {...viewProps} />;
}
