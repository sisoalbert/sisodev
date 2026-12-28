import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';

import { AvatarBadge } from '@/components/avatar-badge';
import { Pressable } from '@/components/pressable';
import { Group, Pill, Row, SectionLabel, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { UPDATE_STATUS_LABEL, useAppUpdates } from '@/hooks/use-app-updates';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { useNotificationsStore } from '@/store/notifications-store';

export default function ProfileTabScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const { user, signOut } = useSession();
  const updates = useAppUpdates();
  const unreadNotifications = useNotificationsStore((state) => state.unreadCount);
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
            Profile
          </ThemedText>
          <ThemedText themeColor="textSecondary" style={styles.subtitle}>
            Your account and app settings.
          </ThemedText>
        </View>
      </View>

      <View style={styles.section}>
        <SectionLabel>Account</SectionLabel>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open profile"
          onPress={() => router.push('/profile/details')}
          style={({ pressed }) => [
            styles.accountCard,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
            pressed && styles.pressed,
          ]}>
          <AvatarBadge
            username={user?.username}
            email={user?.email}
            imageUrl={user?.avatarUrl}
            size={76}
          />
          <View style={styles.accountText}>
            <View style={styles.accountNameRow}>
              <ThemedText numberOfLines={1} style={styles.accountName}>
                {displayName}
              </ThemedText>
              {user && !user.emailVerified ? (
                <Pill label="UNVERIFIED" color={TINTS.amber} />
              ) : null}
            </View>
            <ThemedText numberOfLines={1} themeColor="textSecondary" style={styles.accountEmail}>
              {user?.email ?? 'Authenticated user'}
            </ThemedText>
          </View>
        </Pressable>
      </View>

      <View style={styles.section}>
        <SectionLabel>Workspace</SectionLabel>
        <Group>
          <Row
            icon={{ ios: 'person.crop.circle', android: 'person', web: 'person' }}
            tint={TINTS.blue}
            title="Profile details"
            subtitle="Photo, username and email"
            onPress={() => router.push('/profile/details')}
          />
          <Row
            icon={{ ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' }}
            tint={TINTS.violet}
            title="Agent Space"
            subtitle="Your AI agents"
            onPress={() => router.push('/profile/space')}
          />
          <Row
            icon={{ ios: 'bell', android: 'notifications', web: 'notifications' }}
            tint={TINTS.red}
            title="Notifications"
            subtitle={
              unreadNotifications > 0
                ? `${unreadNotifications} unread · alerts & push settings`
                : 'Alerts & push settings'
            }
            trailing={
              unreadNotifications > 0 ? (
                <Pill
                  label={unreadNotifications > 99 ? '99+' : String(unreadNotifications)}
                  color={TINTS.red}
                  soft={false}
                />
              ) : undefined
            }
            onPress={() => router.push('/profile/notifications')}
          />
          <Row
            icon={{ ios: 'laptopcomputer.and.iphone', android: 'devices', web: 'devices' }}
            tint={TINTS.green}
            title="Connections"
            subtitle="Devices signed in to your account"
            onPress={() => router.push('/profile/connections')}
          />
          <Row
            icon={{ ios: 'gearshape', android: 'settings', web: 'settings' }}
            tint={TINTS.amber}
            title="Settings"
            subtitle="Security, app updates & account"
            onPress={() => router.push('/profile/settings')}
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
  section: {
    gap: Spacing.two + 2,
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
    columnGap: Spacing.two,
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
});
