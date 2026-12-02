import { useWindowDimensions } from 'react-native';

import { MaxContentWidth } from '@/constants/theme';

export function useContentWidth() {
  const { width } = useWindowDimensions();

  return Math.min(width, MaxContentWidth);
}
