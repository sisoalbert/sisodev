import { router } from 'expo-router';
import { useState } from 'react';

import { AuthButton, AuthField, AuthLink, AuthScreen } from '@/components/auth-screen';
import { AuthApiError, requestPasswordReset } from '@/lib/auth-api';
import { haptic } from '@/lib/haptics';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (isSubmitting) return;

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !EMAIL_REGEX.test(trimmedEmail)) {
      haptic('error');
      setError('Enter a valid email address.');
      return;
    }

    setError(null);
    setIsSubmitting(true);
    try {
      await requestPasswordReset(trimmedEmail);
      haptic('success');
      router.push({ pathname: '/reset-password', params: { email: trimmedEmail } });
    } catch (err) {
      haptic('error');
      setError(
        err instanceof AuthApiError
          ? err.message
          : 'Something went wrong while sending the code. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthScreen
      tag="RESET PASSWORD"
      title="Forgot password"
      subtitle="Enter your email and we will send you a 6-digit code to reset your password."
      error={error}>
      <AuthField
        label="Email"
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          if (error) setError(null);
        }}
        placeholder="you@example.com"
        autoComplete="email"
        textContentType="emailAddress"
        keyboardType="email-address"
        returnKeyType="done"
        editable={!isSubmitting}
        onSubmitEditing={handleSubmit}
      />
      <AuthButton label="Send code" onPress={handleSubmit} loading={isSubmitting} />
      <AuthLink label="Back to sign in" onPress={() => router.replace('/sign-in')} />
    </AuthScreen>
  );
}
