import { KeyboardAvoidingView, type KeyboardAvoidingViewProps } from 'react-native-keyboard-controller';

/**
 * Lifts its content above the on-screen keyboard. The app draws edge to edge on Android, where
 * the window no longer resizes for the keyboard and React Native's own avoiding view does
 * nothing, so the keyboard covered the bottom of the screen (the note format bar). The
 * keyboard controller reads the real keyboard height from the window insets instead; it needs
 * the `KeyboardProvider` at the app root (`keyboard-provider.android.tsx`).
 */
export function KeyboardAvoider(props: KeyboardAvoidingViewProps) {
  return <KeyboardAvoidingView behavior="padding" {...props} />;
}
