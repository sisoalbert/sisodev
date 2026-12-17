import { Linking, Platform } from 'react-native';

import { normalizeUrl } from '@/lib/links';

/** Opens a link in the browser, mail or phone app. Returns false when it is not a safe link. */
export function openLink(raw: string): boolean {
  const url = normalizeUrl(raw);
  if (!url) {
    return false;
  }
  if (Platform.OS === 'web') {
    window.open(url, '_blank', 'noopener,noreferrer');
  } else {
    void Linking.openURL(url).catch(() => undefined);
  }
  return true;
}
