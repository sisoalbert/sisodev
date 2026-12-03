import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { type ThemePreference, useThemePreference } from '@/context/theme-preference';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function AvatarScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const { preference, setPreference, colorScheme } = useThemePreference();
  const { user, signOut, signOutAll } = useSession();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async (allDevices: boolean) => {
    if (signingOut) return;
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
            disabled={signingOut}
            onPress={() => handleSignOut(true)}
            style={({ pressed }) => [
              styles.accountSecondaryButton,
              (pressed || signingOut) && styles.segmentPressed,
            ]}>
            <ThemedText type="small" themeColor="textSecondary">
              Sign out of all devices
            </ThemedText>
          </Pressable>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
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
});
