import { type TurboModule, TurboModuleRegistry } from 'react-native';

interface NativeClipboardSpec extends TurboModule {
  getString(): Promise<string>;
  setString(content: string): void;
}

/**
 * Writes plain text to the device clipboard using React Native's built-in `Clipboard`
 * TurboModule (`RCTClipboard` on iOS, `ClipboardModule` on Android). This avoids adding a new
 * native module (`expo-clipboard`), so the fix ships in an OTA update to existing builds.
 */
export function copyTextToClipboard(text: string): void {
  if (!text) {
    return;
  }
  try {
    TurboModuleRegistry.get<NativeClipboardSpec>('Clipboard')?.setString(text);
  } catch {
    // Ignore clipboard write failures on unsupported environments.
  }
}
