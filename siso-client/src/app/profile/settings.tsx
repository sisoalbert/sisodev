import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';

import { AiQuotaCard } from '@/components/ai-quota';
import { GoogleSignInButton } from '@/components/google-sign-in-button';
import { Pressable } from '@/components/pressable';
import { SegmentedControl } from '@/components/segmented-control';
import { Group, DANGER, Row, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { type ThemePreference, useThemePreference } from '@/context/theme-preference';
import { UPDATE_STATUS_LABEL, useAppUpdates } from '@/hooks/use-app-updates';
import { useTheme } from '@/hooks/use-theme';
import { AuthApiError } from '@/lib/auth-api';
import { haptic } from '@/lib/haptics';

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function SettingsScreen() {
  const theme = useTheme();
  const { preference, setPreference } = useThemePreference();
  const { user, signOutAll, deleteAccount, deleteAccountWithGoogle } = useSession();
  const updates = useAppUpdates();
  const [signingOut, setSigningOut] = useState(false);
  const [showDeleteForm, setShowDeleteForm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const handleSignOutAll = async () => {
    if (signingOut || deleting) return;
    setSigningOut(true);
    try {
      await signOutAll();
    } finally {
      setSigningOut(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (deleting || signingOut) return;
    if (deletePassword.length === 0) {
      haptic('error');
      setDeleteError('Enter your current password to confirm.');
      return;
    }

    setDeleteError(null);
    setDeleting(true);
    try {
      await deleteAccount(deletePassword);
    } catch (error) {
      haptic('error');
      setDeleteError(
        error instanceof AuthApiError
          ? error.message
          : 'Unable to delete account. Please try again.'
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleDeleteWithGoogle = async (googleIdToken: string) => {
    if (deleting || signingOut) return;

    setDeleteError(null);
    setDeleting(true);
    try {
      await deleteAccountWithGoogle(googleIdToken);
    } catch (error) {
      haptic('error');
      setDeleteError(
        error instanceof AuthApiError
          ? error.message
          : 'Unable to delete account. Please try again.'
      );
    } finally {
      setDeleting(false);
    }
  };

  const cancelDelete = () => {
    setShowDeleteForm(false);
    setDeletePassword('');
    setDeleteError(null);
  };

  return (
    <SubPage title="Settings" subtitle="Security, app updates and your account.">
      <View style={styles.section}>
        <SectionLabel>Theme</SectionLabel>
        <SegmentedControl
          label="Theme"
          options={THEME_OPTIONS}
          value={preference}
          onChange={setPreference}
        />
      </View>

      <View style={styles.section}>
        <SectionLabel>AI allowance</SectionLabel>
        <AiQuotaCard />
      </View>

      <View style={styles.section}>
        <SectionLabel>Security</SectionLabel>
        <Group>
          <Row
            icon={{ ios: 'checkmark.seal', android: 'verified', web: 'verified' }}
            tint={user?.emailVerified ? TINTS.green : TINTS.amber}
            title="Email verification"
            subtitle={user?.emailVerified ? 'Your email is verified' : 'Verify your email address'}
            onPress={user && !user.emailVerified ? () => router.push('/verify-email') : undefined}
          />
          <Row
            icon={{ ios: 'laptopcomputer.and.iphone', android: 'devices', web: 'devices' }}
            tint={TINTS.green}
            title="Connections"
            subtitle="Devices signed in to your account"
            onPress={() => router.push('/profile/connections')}
          />
          <Row
            icon={{ ios: 'iphone.and.arrow.forward', android: 'devices', web: 'devices' }}
            tint={TINTS.blue}
            title="Sign out of all devices"
            subtitle="End every active session, including this one"
            disabled={signingOut || deleting}
            trailing={signingOut ? <ActivityIndicator color={theme.text} /> : undefined}
            onPress={handleSignOutAll}
          />
        </Group>
      </View>

      <View style={styles.section}>
        <SectionLabel>App</SectionLabel>
        <Group>
          <Row
            icon={{ ios: 'arrow.triangle.2.circlepath', android: 'system_update', web: 'system_update' }}
            tint={TINTS.green}
            title="App updates"
            subtitle={`${updates.appVersion ? `Version ${updates.appVersion} · ` : ''}${UPDATE_STATUS_LABEL[updates.status]}`}
            onPress={() => router.push('/profile/update-details')}
          />
          <Row
            icon={{ ios: 'doc.text', android: 'description', web: 'description' }}
            tint={TINTS.violet}
            title="Terms & Policies"
            subtitle="Terms, privacy, cookies & licensing"
            onPress={() => router.push('/profile/terms')}
          />
        </Group>
      </View>

      <View style={styles.section}>
        <SectionLabel>Danger zone</SectionLabel>
        {!showDeleteForm ? (
          <Group>
            <Row
              icon={{ ios: 'trash', android: 'delete', web: 'delete' }}
              title="Delete account"
              subtitle="Permanently remove your account and notes"
              destructive
              disabled={signingOut || deleting}
              onPress={() => {
                setDeleteError(null);
                setDeletePassword('');
                setShowDeleteForm(true);
              }}
            />
          </Group>
        ) : (
          <View
            style={[
              styles.deleteCard,
              { backgroundColor: theme.backgroundElement, borderColor: DANGER },
            ]}>
            <ThemedText type="small" themeColor="textSecondary">
              {user?.hasPassword === false
                ? 'This permanently deletes your account and signs you out on all devices. Confirm with Google to continue.'
                : 'This permanently deletes your account and signs you out on all devices. Enter your current password to confirm.'}
            </ThemedText>

            {deleteError ? (
              <ThemedText type="small" accessibilityRole="alert" style={styles.errorText}>
                {deleteError}
              </ThemedText>
            ) : null}

            {user?.hasPassword === false ? (
              <>
                <GoogleSignInButton
                  label="Confirm with Google"
                  webText="continue_with"
                  explicit
                  disabled={signingOut}
                  loading={deleting}
                  onIdToken={handleDeleteWithGoogle}
                  onError={setDeleteError}
                />
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Cancel account deletion"
                    disabled={deleting}
                    onPress={cancelDelete}
                    style={({ pressed }) => [
                      styles.button,
                      { borderColor: theme.backgroundSelected, borderWidth: 1.5 },
                      (pressed || deleting) && styles.pressed,
                    ]}>
                    <ThemedText type="smallBold">Cancel</ThemedText>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <TextInput
                  value={deletePassword}
                  onChangeText={(value) => {
                    setDeletePassword(value);
                    if (deleteError) setDeleteError(null);
                  }}
                  placeholder="Current password"
                  placeholderTextColor={theme.textSecondary}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="current-password"
                  textContentType="password"
                  returnKeyType="done"
                  editable={!deleting}
                  onSubmitEditing={handleDeleteAccount}
                  accessibilityLabel="Current password"
                  style={[
                    styles.input,
                    {
                      borderColor: theme.backgroundSelected,
                      color: theme.text,
                      backgroundColor: theme.background,
                    },
                  ]}
                />

                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Cancel account deletion"
                    disabled={deleting}
                    onPress={cancelDelete}
                    style={({ pressed }) => [
                      styles.button,
                      { borderColor: theme.backgroundSelected, borderWidth: 1.5 },
                      (pressed || deleting) && styles.pressed,
                    ]}>
                    <ThemedText type="smallBold">Cancel</ThemedText>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Confirm delete account"
                    disabled={deleting}
                    haptic="warning"
                    onPress={handleDeleteAccount}
                    style={({ pressed }) => [
                      styles.button,
                      { backgroundColor: DANGER },
                      (pressed || deleting) && styles.pressed,
                    ]}>
                    {deleting ? (
                      <ActivityIndicator color="#ffffff" />
                    ) : (
                      <ThemedText type="smallBold" style={styles.confirmLabel}>
                        Confirm delete
                      </ThemedText>
                    )}
                  </Pressable>
                </View>
              </>
            )}
          </View>
        )}
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two + 2,
  },
  pressed: {
    opacity: 0.7,
  },
  deleteCard: {
    borderRadius: 24,
    borderWidth: 1.5,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  errorText: {
    color: DANGER,
    fontWeight: '500',
  },
  input: {
    height: 48,
    borderRadius: 14,
    borderWidth: 1.5,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  button: {
    flex: 1,
    height: 46,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmLabel: {
    color: '#ffffff',
  },
});
