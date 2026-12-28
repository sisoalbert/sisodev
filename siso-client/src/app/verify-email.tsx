import { router } from 'expo-router';
import { useState } from 'react';

import { AuthButton, AuthField, AuthLink, AuthScreen } from '@/components/auth-screen';
import { useSession } from '@/context/session';
import { AuthApiError } from '@/lib/auth-api';
import { haptic } from '@/lib/haptics';

const CODE_REGEX = /^\d{6}$/;

export default function VerifyEmailScreen() {
  const { user, verifyEmail, resendVerification } = useSession();

  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);

  const clearMessages = () => {
    if (error) setError(null);
    if (notice) setNotice(null);
  };

  const handleSubmit = async () => {
    if (isSubmitting) return;

    if (!CODE_REGEX.test(code.trim())) {
      haptic('error');
      setError('Enter the 6-digit code from your email.');
      return;
    }

    setError(null);
    setNotice(null);
    setIsSubmitting(true);
    try {
      await verifyEmail(code);
      haptic('success');
      router.replace('/');
    } catch (err) {
      haptic('error');
      setError(
        err instanceof AuthApiError
          ? err.message
          : 'Something went wrong while verifying your email. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (isResending || isSubmitting) return;

    setError(null);
    setNotice(null);
    setIsResending(true);
    try {
      await resendVerification();
      haptic('success');
      setNotice('We sent you a new code.');
    } catch (err) {
      if (err instanceof AuthApiError && err.status === 409) {
        router.replace('/');
        return;
      }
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
      tag="VERIFY EMAIL"
      title="Check your email"
      subtitle={`We sent a 6-digit code to ${user?.email ?? 'your email address'}. It expires in 30 minutes.`}
      error={error}
      notice={notice}>
      <AuthField
        label="Code"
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
        returnKeyType="done"
        editable={!isSubmitting}
        onSubmitEditing={handleSubmit}
      />
      <AuthButton label="Verify email" onPress={handleSubmit} loading={isSubmitting} />
      <AuthLink label="Send a new code" onPress={handleResend} disabled={isResending} />
      <AuthLink label="Skip for now" onPress={() => router.replace('/')} />
    </AuthScreen>
  );
}
