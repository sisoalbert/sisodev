import { KeyboardAvoidingView, type KeyboardAvoidingViewProps } from 'react-native';

/**
 * Lifts its content above the on-screen keyboard. iOS and web: React Native's own view (the
 * Android version is in `keyboard-avoider.android.tsx`). Use this for every screen or dialog with
 * a text field instead of React Native's view, which does nothing on Android. Not around `Chat`:
 * the chat library lifts its own message box, so it would move twice.
 */
export function KeyboardAvoider(props: KeyboardAvoidingViewProps) {
  return <KeyboardAvoidingView behavior="padding" {...props} />;
}
