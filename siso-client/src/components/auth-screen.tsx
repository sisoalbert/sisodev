import { type ComponentProps, type ComponentRef, type PropsWithChildren, type Ref } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';

type AuthScreenProps = PropsWithChildren<{
  tag: string;
  title: string;
  subtitle: string;
  error?: string | null;
  notice?: string | null;
}>;

/** Shared layout for the email-based auth screens (header, error/notice banner, form area). */
export function AuthScreen({ tag, title, subtitle, error, notice, children }: AuthScreenProps) {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const message = error ?? notice;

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
            {tag}
          </ThemedText>
          <ThemedText type="title">{title}</ThemedText>
          <ThemedText themeColor="textSecondary">{subtitle}</ThemedText>
        </View>

        {message ? (
          <View
            accessibilityRole={error ? 'alert' : undefined}
            style={[
              styles.banner,
              { backgroundColor: theme.backgroundElement, borderColor: theme.text },
            ]}>
            <ThemedText type="small" style={styles.bannerText}>
              {message}
            </ThemedText>
          </View>
        ) : null}

        <View style={styles.form}>{children}</View>
      </ScrollView>
    </KeyboardAvoider>
  );
}

type AuthFieldProps = ComponentProps<typeof TextInput> & {
  label: string;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
};

export function AuthField({ label, inputRef, style, ...inputProps }: AuthFieldProps) {
  const theme = useTheme();

  return (
    <View style={styles.field}>
      <ThemedText style={styles.fieldLabel}>{label}</ThemedText>
      <TextInput
        ref={inputRef}
        accessibilityLabel={label}
        placeholderTextColor={theme.textSecondary}
        autoCapitalize="none"
        autoCorrect={false}
        style={[styles.input, { borderColor: theme.text, color: theme.text }, style]}
        {...inputProps}
      />
    </View>
  );
}

type AuthButtonProps = {
  label: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
};

export function AuthButton({ label, onPress, loading = false, disabled = false }: AuthButtonProps) {
  const theme = useTheme();
  const isDisabled = loading || disabled;

  return (
    <Pressable
      haptic="press"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.submitButton,
        { backgroundColor: theme.text, borderColor: theme.text },
        (pressed || isDisabled) && styles.pressed,
      ]}>
      {loading ? (
        <ActivityIndicator color={theme.background} />
      ) : (
        <ThemedText style={[styles.submitLabel, { color: theme.background }]}>{label}</ThemedText>
      )}
    </Pressable>
  );
}

type AuthLinkProps = { label: string; onPress: () => void; disabled?: boolean };

export function AuthLink({ label, onPress, disabled = false }: AuthLinkProps) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={8}
      style={[styles.linkWrapper, disabled && styles.pressed]}>
      <ThemedText type="smallBold" style={styles.link}>
        {label}
      </ThemedText>
    </Pressable>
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
  banner: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
  },
  bannerText: {
    fontWeight: '500',
  },
  form: {
    gap: Spacing.three,
  },
  field: {
    gap: Spacing.two,
  },
  fieldLabel: {
    fontSize: 15,
    fontWeight: '600',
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
  linkWrapper: {
    alignSelf: 'center',
  },
  link: {
    textDecorationLine: 'underline',
  },
});
