import { useWindowDimensions } from 'react-native';

import { MaxContentWidth } from '@/constants/theme';

export function useContentWidth() {
  const { width } = useWindowDimensions();

  return width > 0 ? Math.min(width, MaxContentWidth) : undefined;
}
