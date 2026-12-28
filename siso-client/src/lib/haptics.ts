import * as Haptics from 'expo-haptics';
import { AppState, Platform } from 'react-native';

/**
 * Every vibration in the app goes through here, so the feel stays consistent:
 * - `tap`: an ordinary button or row;
 * - `select`: switching between options (tabs, tools, colours, toggles);
 * - `press`: a main action (send, create);
 * - `success` / `warning` / `error`: how something turned out, or a destructive press.
 */
export type HapticKind = 'tap' | 'select' | 'press' | 'success' | 'warning' | 'error';

function playIos(kind: HapticKind): Promise<void> {
  switch (kind) {
    case 'tap':
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    case 'select':
      return Haptics.selectionAsync();
    case 'press':
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    case 'success':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    case 'warning':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    case 'error':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  }
}

/** Android's own haptics engine: crisper than the vibrator, and it follows the touch setting. */
function playAndroid(kind: HapticKind): Promise<void> {
  switch (kind) {
    case 'tap':
      return Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Virtual_Key);
    case 'select':
      return Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Clock_Tick);
    case 'press':
      return Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Context_Click);
    // Confirm and Reject need Android 11; older versions reject and use the vibrator instead.
    case 'success':
      return Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Confirm).catch(() =>
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      );
    case 'warning':
      return Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press);
    case 'error':
      return Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Reject).catch(() =>
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      );
  }
}

/** Fire and forget: a missing vibration must never break an action. Does nothing on web. */
export function haptic(kind: HapticKind = 'tap'): void {
  if (Platform.OS === 'ios') {
    void playIos(kind).catch(() => undefined);
  } else if (Platform.OS === 'android') {
    void playAndroid(kind).catch(() => undefined);
  }
}

/** One message can arrive over the chat socket, the inbox socket and push: vibrate once. */
const INCOMING_COOLDOWN_MS = 1500;
let lastIncomingAt = 0;

/**
 * Vibration for a message or notification that arrives while the app is open. In the background
 * the system notification does it. Uses the vibrator on Android, as nothing was touched.
 */
export function hapticIncoming(): void {
  if (Platform.OS === 'web' || AppState.currentState !== 'active') return;
  const now = Date.now();
  if (now - lastIncomingAt < INCOMING_COOLDOWN_MS) return;
  lastIncomingAt = now;
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
}
