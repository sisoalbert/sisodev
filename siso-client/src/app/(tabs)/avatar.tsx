import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { type ThemePreference, useThemePreference } from '@/context/theme-preference';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { AuthApiError } from '@/lib/auth-api';

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function AvatarScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const { preference, setPreference, colorScheme } = useThemePreference();
  const { user, signOut, signOutAll, deleteAccount } = useSession();
  const [signingOut, setSigningOut] = useState(false);
  const [showDeleteForm, setShowDeleteForm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const handleSignOut = async (allDevices: boolean) => {
    if (signingOut || deleting) return;
    setSigningOut(true);
    try {
      if (allDevices) {
        await signOutAll();
      } else {
        await signOut();
      }
    } finally {
      setSigningOut(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (deleting || signingOut) return;
    if (deletePassword.length === 0) {
      setDeleteError('Enter your current password to confirm.');
      return;
    }

    setDeleteError(null);
    setDeleting(true);
    try {
      await deleteAccount(deletePassword);
    } catch (error) {
      if (error instanceof AuthApiError) {
        setDeleteError(error.message);
      } else {
        setDeleteError('Unable to delete account. Please try again.');
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.contentContainer,
        contentWidth !== undefined && { width: contentWidth },
      ]}>
      <ThemedView style={styles.header}>
        <ThemedText type="title">Avatar</ThemedText>
        <ThemedText themeColor="textSecondary">
          Your profile and avatar settings.
        </ThemedText>
      </ThemedView>

      <View style={styles.section}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
          Theme
        </ThemedText>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Theme"
          style={[styles.segmentedControl, { backgroundColor: theme.backgroundElement }]}>
          {THEME_OPTIONS.map((option) => {
            const isSelected = preference === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: isSelected }}
                onPress={() => setPreference(option.value)}
                style={({ pressed }) => [
                  styles.segment,
                  isSelected && [
                    styles.segmentActive,
                    {
                      backgroundColor:
                        colorScheme === 'dark' ? theme.backgroundSelected : theme.background,
                    },
                  ],
                  pressed && !isSelected && styles.segmentPressed,
                ]}>
                <ThemedText
                  type="small"
                  themeColor={isSelected ? 'text' : 'textSecondary'}
                  style={isSelected ? styles.segmentLabelActive : undefined}>
                  {option.label}
                </ThemedText>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.section}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
          Account
        </ThemedText>
        <View style={[styles.accountCard, { backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Signed in as
          </ThemedText>
          <ThemedText style={styles.accountEmail}>{user?.email ?? 'Authenticated user'}</ThemedText>
          {user && !user.emailVerified ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Verify your email"
              onPress={() => router.push('/verify-email')}
              hitSlop={8}>
              <ThemedText type="small" style={styles.verifyLink}>
                Email not verified. Verify now
              </ThemedText>
            </Pressable>
          ) : null}
        </View>

        <View style={styles.accountActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sign out"
            disabled={signingOut}
            onPress={() => handleSignOut(false)}
            style={({ pressed }) => [
              styles.accountButton,
              { borderColor: theme.text },
              (pressed || signingOut) && styles.segmentPressed,
            ]}>
            {signingOut ? (
              <ActivityIndicator color={theme.text} />
            ) : (
              <ThemedText style={styles.accountButtonLabel}>Sign out</ThemedText>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sign out of all devices"
            disabled={signingOut || deleting}
            onPress={() => handleSignOut(true)}
            style={({ pressed }) => [
              styles.accountSecondaryButton,
              (pressed || signingOut || deleting) && styles.segmentPressed,
            ]}>
            <ThemedText type="small" themeColor="textSecondary">
              Sign out of all devices
            </ThemedText>
          </Pressable>
        </View>
      </View>

      <View style={styles.section}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
          Danger zone
        </ThemedText>

        {!showDeleteForm ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Delete account"
            disabled={signingOut || deleting}
            onPress={() => {
              setDeleteError(null);
              setDeletePassword('');
              setShowDeleteForm(true);
            }}
            style={({ pressed }) => [
              styles.dangerButton,
              (pressed || signingOut || deleting) && styles.segmentPressed,
            ]}>
            <ThemedText style={styles.dangerButtonLabel}>Delete account</ThemedText>
          </Pressable>
        ) : (
          <View style={[styles.deleteCard, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="small" themeColor="textSecondary">
              This permanently deletes your account and signs you out on all devices. Enter your
              current password to confirm.
            </ThemedText>

            {deleteError ? (
              <ThemedText type="small" accessibilityRole="alert" style={styles.dangerErrorText}>
                {deleteError}
              </ThemedText>
            ) : null}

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
              style={[styles.deleteInput, { borderColor: theme.text, color: theme.text }]}
            />

            <View style={styles.deleteActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel account deletion"
                disabled={deleting}
                onPress={() => {
                  setShowDeleteForm(false);
                  setDeletePassword('');
                  setDeleteError(null);
                }}
                style={({ pressed }) => [
                  styles.cancelDeleteButton,
                  { borderColor: theme.text },
                  (pressed || deleting) && styles.segmentPressed,
                ]}>
                <ThemedText type="small">Cancel</ThemedText>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Confirm delete account"
                disabled={deleting}
                onPress={handleDeleteAccount}
                style={({ pressed }) => [
                  styles.confirmDeleteButton,
                  (pressed || deleting) && styles.segmentPressed,
                ]}>
                {deleting ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <ThemedText type="smallBold" style={styles.confirmDeleteLabel}>
                    Confirm delete
                  </ThemedText>
                )}
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  verifyLink: {
    textDecorationLine: 'underline',
    fontWeight: '600',
  },
  scrollView: {
    flex: 1,
  },
  contentContainer: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    gap: Spacing.four,
  },
  header: {
    gap: Spacing.two,
  },
  section: {
    gap: Spacing.two,
  },
  sectionLabel: {
    paddingLeft: Spacing.one,
  },
  segmentedControl: {
    flexDirection: 'row',
    padding: Spacing.one,
    borderRadius: 14,
    gap: Spacing.one,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: Spacing.two,
    borderRadius: 10,
  },
  segmentActive: {
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.08)',
  },
  segmentPressed: {
    opacity: 0.7,
  },
  segmentLabelActive: {
    fontWeight: '600',
  },
  accountCard: {
    borderRadius: 14,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    gap: 4,
  },
  accountEmail: {
    fontSize: 15,
    fontWeight: '600',
  },
  accountActions: {
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
  accountButton: {
    height: 48,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountButtonLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  accountSecondaryButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing.two,
  },
  dangerButton: {
    height: 48,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerButtonLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: '#DC2626',
  },
  deleteCard: {
    borderRadius: 14,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  dangerErrorText: {
    color: '#DC2626',
    fontWeight: '500',
  },
  deleteInput: {
    height: 46,
    borderRadius: 10,
    borderWidth: 1.5,
    paddingHorizontal: Spacing.three,
    fontSize: 15,
  },
  deleteActions: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  cancelDeleteButton: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmDeleteButton: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmDeleteLabel: {
    color: '#ffffff',
  },
});
