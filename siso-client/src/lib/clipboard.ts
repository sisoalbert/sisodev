import * as Clipboard from 'expo-clipboard';

/** Copies plain text. The web version (`clipboard.web.ts`) adds a fallback for older browsers. */
export function copyTextToClipboard(text: string): void {
  if (!text) {
    return;
  }
  void Clipboard.setStringAsync(text).catch(() => {
    // Ignore clipboard write failures on unsupported environments.
  });
}
