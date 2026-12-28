import { Link, router } from 'expo-router';
import { type ComponentRef, useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { GoogleSignInButton } from '@/components/google-sign-in-button';
import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { AuthLegalNotice } from '@/components/legal-document';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { AuthApiError } from '@/lib/auth-api';
import { haptic } from '@/lib/haptics';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

export default function SignUpScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const { signUp, signInWithGoogle } = useSession();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false);

  const isBusy = isSubmitting || isGoogleSubmitting;
  const passwordInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const confirmInputRef = useRef<ComponentRef<typeof TextInput>>(null);

  const handleGoogleIdToken = async (idToken: string) => {
    if (isBusy) return;
    setError(null);
    setIsGoogleSubmitting(true);
    try {
      await signInWithGoogle(idToken);
      haptic('success');
      router.replace('/');
    } catch (err) {
      haptic('error');
      if (err instanceof AuthApiError) {
        setError(err.message);
      } else {
        setError('Something went wrong while signing up with Google. Please try again.');
      }
    } finally {
      setIsGoogleSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (isBusy) return;

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !EMAIL_REGEX.test(trimmedEmail)) {
      haptic('error');
      setError('Enter a valid email address.');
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
    setIsSubmitting(true);
    try {
      await signUp(trimmedEmail, password);
      haptic('success');
      router.replace('/verify-email');
    } catch (err) {
      haptic('error');
      if (err instanceof AuthApiError) {
        setError(err.message);
      } else {
        setError('Something went wrong while creating your account. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <KeyboardAvoider style={[styles.flex, { backgroundColor: theme.background }]}>
      <ScrollView
        style={[styles.flex, { backgroundColor: theme.background }]}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.contentContainer,
          contentWidth !== undefined && { width: contentWidth },
        ]}>
        <View style={styles.header}>
          <ThemedText themeColor="textSecondary" style={styles.tag}>
            CREATE ACCOUNT
          </ThemedText>
          <ThemedText type="title">Sign up</ThemedText>
          <ThemedText themeColor="textSecondary">
            Create an account with your email and password.
          </ThemedText>
        </View>

        {error ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.errorBox,
              { backgroundColor: theme.backgroundElement, borderColor: theme.text },
            ]}>
            <ThemedText type="small" style={styles.errorText}>
              {error}
            </ThemedText>
          </View>
        ) : null}

        <View style={styles.form}>
          <View style={styles.field}>
            <ThemedText style={styles.fieldLabel}>Email</ThemedText>
            <TextInput
              value={email}
              onChangeText={(value) => {
                setEmail(value);
                if (error) setError(null);
              }}
              placeholder="you@example.com"
              placeholderTextColor={theme.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              keyboardType="email-address"
              returnKeyType="next"
              editable={!isBusy}
              onSubmitEditing={() => passwordInputRef.current?.focus()}
              accessibilityLabel="Email"
              style={[styles.input, { borderColor: theme.text, color: theme.text }]}
            />
          </View>

          <View style={styles.field}>
            <View style={styles.labelRow}>
              <ThemedText style={styles.fieldLabel}>Password</ThemedText>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                onPress={() => setShowPassword((prev) => !prev)}
                hitSlop={8}>
                <ThemedText type="small" themeColor="textSecondary" style={styles.toggleText}>
                  {showPassword ? 'Hide' : 'Show'}
                </ThemedText>
              </Pressable>
            </View>
            <TextInput
              ref={passwordInputRef}
              value={password}
              onChangeText={(value) => {
                setPassword(value);
                if (error) setError(null);
              }}
              placeholder="At least 8 characters"
              placeholderTextColor={theme.textSecondary}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="new-password"
              textContentType="newPassword"
              returnKeyType="next"
              editable={!isBusy}
              onSubmitEditing={() => confirmInputRef.current?.focus()}
              accessibilityLabel="Password"
              style={[styles.input, { borderColor: theme.text, color: theme.text }]}
            />
          </View>

          <View style={styles.field}>
            <ThemedText style={styles.fieldLabel}>Confirm password</ThemedText>
            <TextInput
              ref={confirmInputRef}
              value={confirmPassword}
              onChangeText={(value) => {
                setConfirmPassword(value);
                if (error) setError(null);
              }}
              placeholder="Re-enter your password"
              placeholderTextColor={theme.textSecondary}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="new-password"
              textContentType="newPassword"
              returnKeyType="done"
              editable={!isBusy}
              onSubmitEditing={handleSubmit}
              accessibilityLabel="Confirm password"
              style={[styles.input, { borderColor: theme.text, color: theme.text }]}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Create account"
            accessibilityState={{ disabled: isBusy, busy: isSubmitting }}
            disabled={isBusy}
            haptic="press"
            onPress={handleSubmit}
            style={({ pressed }) => [
              styles.submitButton,
              { backgroundColor: theme.text, borderColor: theme.text },
              (pressed || isBusy) && styles.pressed,
            ]}>
            {isSubmitting ? (
              <ActivityIndicator color={theme.background} />
            ) : (
              <ThemedText style={[styles.submitLabel, { color: theme.background }]}>
                Create account
              </ThemedText>
            )}
          </Pressable>

          <View style={styles.divider}>
            <View style={[styles.dividerLine, { backgroundColor: theme.backgroundSelected }]} />
            <ThemedText type="small" themeColor="textSecondary">
              or
            </ThemedText>
            <View style={[styles.dividerLine, { backgroundColor: theme.backgroundSelected }]} />
          </View>

          <GoogleSignInButton
            webText="signup_with"
            disabled={isSubmitting}
            loading={isGoogleSubmitting}
            onIdToken={handleGoogleIdToken}
            onError={setError}
          />
        </View>

        <View style={styles.footer}>
          <ThemedText type="small" themeColor="textSecondary">
            Already have an account?
          </ThemedText>
          <Link href="/sign-in" replace asChild>
            <Pressable accessibilityRole="link" hitSlop={8}>
              <ThemedText type="smallBold" style={styles.footerLink}>
                Sign in
              </ThemedText>
            </Pressable>
          </Link>
        </View>

        <AuthLegalNotice variant="sign-up" />
      </ScrollView>
    </KeyboardAvoider>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  contentContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.five,
    gap: Spacing.four,
  },
  header: {
    gap: Spacing.two,
  },
  tag: {
    fontFamily: Fonts.mono,
    fontSize: 12,
    letterSpacing: 1.2,
  },
  errorBox: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
  },
  errorText: {
    fontWeight: '500',
  },
  form: {
    gap: Spacing.three,
  },
  field: {
    gap: Spacing.two,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  fieldLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  toggleText: {
    fontFamily: Fonts.mono,
    fontSize: 12,
  },
  input: {
    height: 50,
    borderRadius: 12,
    borderWidth: 1.5,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
  submitButton: {
    height: 54,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: Spacing.two,
  },
  submitLabel: {
    fontSize: 16,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.7,
  },
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginVertical: Spacing.one,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  footerLink: {
    textDecorationLine: 'underline',
  },
});
