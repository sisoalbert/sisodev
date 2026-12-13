import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AvatarBadge } from '@/components/avatar-badge';
import { Icon } from '@/components/icon';
import { SegmentedControl } from '@/components/segmented-control';
import { Group, Pill, Row, SectionLabel, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { type ThemePreference, useThemePreference } from '@/context/theme-preference';
import { UPDATE_STATUS_LABEL, useAppUpdates } from '@/hooks/use-app-updates';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function AvatarScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const { preference, setPreference, colorScheme } = useThemePreference();
  const { user, signOut } = useSession();
  const updates = useAppUpdates();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  };

  const displayName = user?.username ? `@${user.username}` : 'Set a username';
  const isDark = colorScheme === 'dark';

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.contentContainer,
        contentWidth !== undefined && { width: contentWidth },
      ]}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <ThemedText accessibilityRole="header" style={styles.title}>
            Avatar
          </ThemedText>
          <ThemedText themeColor="textSecondary" style={styles.subtitle}>
            Your profile, app settings, and legal preferences.
          </ThemedText>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          onPress={() => setPreference(isDark ? 'light' : 'dark')}
          style={({ pressed }) => [
            styles.modeChip,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
            pressed && styles.pressed,
          ]}>
          <ThemedText type="small">{isDark ? 'Dark Mode' : 'Light Mode'}</ThemedText>
        </Pressable>
      </View>

      <View style={styles.section}>
        <SectionLabel
          action={
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="View profile"
              onPress={() => router.push('/profile')}
              hitSlop={8}
              style={({ pressed }) => [styles.viewProfile, pressed && styles.pressed]}>
              <ThemedText type="small" style={styles.viewProfileLabel}>
                View Profile
              </ThemedText>
              <Icon name="chevron-right" size={16} color={theme.text} />
            </Pressable>
          }>
          Account
        </SectionLabel>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open profile"
          onPress={() => router.push('/profile')}
          style={({ pressed }) => [
            styles.accountCard,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
            pressed && styles.pressed,
          ]}>
          <AvatarBadge username={user?.username} email={user?.email} size={76} />
          <View style={styles.accountText}>
            <View style={styles.accountNameRow}>
              <ThemedText numberOfLines={1} style={styles.accountName}>
                {displayName}
              </ThemedText>
              {user ? (
                <Pill
                  label={user.emailVerified ? 'VERIFIED' : 'UNVERIFIED'}
                  color={user.emailVerified ? TINTS.green : TINTS.amber}
                />
              ) : null}
            </View>
            <ThemedText numberOfLines={1} themeColor="textSecondary" style={styles.accountEmail}>
              {user?.email ?? 'Authenticated user'}
            </ThemedText>
          </View>
          <View style={[styles.chevronCircle, { backgroundColor: theme.backgroundSelected }]}>
            <Icon name="chevron-right" size={18} color={theme.text} />
          </View>
        </Pressable>
      </View>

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
        <SectionLabel>Workspace &amp; Legal</SectionLabel>
        <Group>
          <Row
            icon={{ ios: 'person.crop.circle', android: 'person', web: 'person' }}
            tint={TINTS.blue}
            title="Profile & Avatar"
            subtitle="Edit handle and avatar color"
            onPress={() => router.push('/profile')}
          />
          <Row
            icon={{ ios: 'gearshape', android: 'settings', web: 'settings' }}
            tint={TINTS.amber}
            title="Settings"
            subtitle="Security, app updates & account"
            onPress={() => router.push('/settings')}
          />
          <Row
            icon={{ ios: 'doc.text', android: 'description', web: 'description' }}
            tint={TINTS.violet}
            title="Terms & Conditions"
            subtitle="Usage policy, data privacy & licensing"
            trailing={
              <View style={styles.rowTrailing}>
                <Pill label="T&C" color={TINTS.slate} />
                <Icon name="chevron-right" size={18} color={theme.textSecondary} />
              </View>
            }
            onPress={() => router.push('/terms')}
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
            onPress={() => router.push('/update-details')}
          />
          <Row
            icon={{
              ios: 'rectangle.portrait.and.arrow.right',
              android: 'logout',
              web: 'logout',
            }}
            title="Sign out"
            subtitle="Sign out on this device"
            destructive
            disabled={signingOut}
            trailing={signingOut ? <ActivityIndicator color={theme.text} /> : null}
            onPress={handleSignOut}
          />
        </Group>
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
    paddingBottom: 108,
    gap: Spacing.four,
  },
  pressed: {
    opacity: 0.7,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  headerText: {
    flex: 1,
    gap: Spacing.two,
  },
  title: {
    fontSize: 48,
    lineHeight: 54,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 17,
    lineHeight: 24,
  },
  modeChip: {
    marginTop: Spacing.two,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  section: {
    gap: Spacing.two + 2,
  },
  viewProfile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  viewProfileLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  accountCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
  },
  accountText: {
    flex: 1,
    gap: 4,
  },
  accountNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: Spacing.two,
    rowGap: 4,
  },
  accountName: {
    flexShrink: 1,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
  },
  accountEmail: {
    fontSize: 16,
  },
  chevronCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
});
