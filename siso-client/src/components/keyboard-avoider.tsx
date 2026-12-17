import { KeyboardAvoidingView, type KeyboardAvoidingViewProps } from 'react-native';

/**
 * Lifts its content above the on-screen keyboard. iOS and web: React Native's own view (the
 * Android version is in `keyboard-avoider.android.tsx`).
 */
export function KeyboardAvoider(props: KeyboardAvoidingViewProps) {
  return <KeyboardAvoidingView behavior="padding" {...props} />;
}
