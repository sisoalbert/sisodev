import { router, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, useRef, useState } from 'react';
import { type TextInput } from 'react-native';

import { AuthButton, AuthField, AuthLink, AuthScreen } from '@/components/auth-screen';
import { AuthApiError, requestPasswordReset, resetPasswordWithCode } from '@/lib/auth-api';
import { haptic } from '@/lib/haptics';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE_REGEX = /^\d{6}$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

export default function ResetPasswordScreen() {
  const params = useLocalSearchParams<{ email?: string }>();

  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);

  const codeInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const confirmInputRef = useRef<ComponentRef<typeof TextInput>>(null);

  const clearMessages = () => {
    if (error) setError(null);
    if (notice) setNotice(null);
  };

  const handleSubmit = async () => {
    if (isSubmitting) return;

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !EMAIL_REGEX.test(trimmedEmail)) {
      haptic('error');
      setError('Enter a valid email address.');
      return;
    }
    if (!CODE_REGEX.test(code.trim())) {
      haptic('error');
      setError('Enter the 6-digit code from your email.');
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      haptic('error');
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      haptic('error');
      setError(`Password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirmPassword) {
      haptic('error');
      setError('Passwords do not match.');
      return;
    }

    setError(null);
    setNotice(null);
    setIsSubmitting(true);
    try {
      await resetPasswordWithCode(trimmedEmail, code, password);
      haptic('success');
      router.replace({ pathname: '/sign-in', params: { notice: 'password-reset' } });
    } catch (err) {
      haptic('error');
      setError(
        err instanceof AuthApiError
          ? err.message
          : 'Something went wrong while resetting your password. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (isResending || isSubmitting) return;

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !EMAIL_REGEX.test(trimmedEmail)) {
      haptic('error');
      setError('Enter a valid email address.');
      return;
    }

    setError(null);
    setNotice(null);
    setIsResending(true);
    try {
      await requestPasswordReset(trimmedEmail);
      haptic('success');
      setNotice('If an account exists for that email, we sent a new code.');
    } catch (err) {
      haptic('error');
      setError(
        err instanceof AuthApiError
          ? err.message
          : 'Something went wrong while sending the code. Please try again.'
      );
    } finally {
      setIsResending(false);
    }
  };

  return (
    <AuthScreen
      tag="RESET PASSWORD"
      title="Enter your code"
      subtitle="If an account exists for that email, we sent a 6-digit code. It expires in 15 minutes."
      error={error}
      notice={notice}>
      <AuthField
        label="Email"
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          clearMessages();
        }}
        placeholder="you@example.com"
        autoComplete="email"
        textContentType="emailAddress"
        keyboardType="email-address"
        returnKeyType="next"
        editable={!isSubmitting}
        onSubmitEditing={() => codeInputRef.current?.focus()}
      />
      <AuthField
        label="Code"
        inputRef={codeInputRef}
        value={code}
        onChangeText={(value) => {
          setCode(value.replace(/\D/g, '').slice(0, 6));
          clearMessages();
        }}
        placeholder="123456"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        keyboardType="number-pad"
        maxLength={6}
        returnKeyType="next"
        editable={!isSubmitting}
        onSubmitEditing={() => passwordInputRef.current?.focus()}
      />
      <AuthField
        label="New password"
        inputRef={passwordInputRef}
        value={password}
        onChangeText={(value) => {
          setPassword(value);
          clearMessages();
        }}
        placeholder="At least 8 characters"
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
        returnKeyType="next"
        editable={!isSubmitting}
        onSubmitEditing={() => confirmInputRef.current?.focus()}
      />
      <AuthField
        label="Confirm new password"
        inputRef={confirmInputRef}
        value={confirmPassword}
        onChangeText={(value) => {
          setConfirmPassword(value);
          clearMessages();
        }}
        placeholder="Re-enter your new password"
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
        returnKeyType="done"
        editable={!isSubmitting}
        onSubmitEditing={handleSubmit}
      />
      <AuthButton label="Reset password" onPress={handleSubmit} loading={isSubmitting} />
      <AuthLink label="Send a new code" onPress={handleResend} disabled={isResending} />
      <AuthLink label="Back to sign in" onPress={() => router.replace('/sign-in')} />
    </AuthScreen>
  );
}
