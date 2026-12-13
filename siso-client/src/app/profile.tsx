import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { AvatarBadge } from '@/components/avatar-badge';
import { Group, Pill, Row, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { AVATAR_ACCENTS, useProfilePrefsStore } from '@/store/profile-prefs-store';

function formatMemberSince(value: string | undefined): string {
  if (!value) return 'Unknown';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Unknown'
    : date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

export default function ProfileScreen() {
  const theme = useTheme();
  const { user } = useSession();
  const accent = useProfilePrefsStore((state) => state.accent);
  const setAccent = useProfilePrefsStore((state) => state.setAccent);

  return (
    <SubPage title="Profile & Avatar" subtitle="How you appear in the app.">
      <View style={styles.hero}>
        <AvatarBadge username={user?.username} email={user?.email} size={120} />
        <View style={styles.heroText}>
          <ThemedText style={styles.heroName}>
            {user?.username ? `@${user.username}` : 'No username yet'}
          </ThemedText>
          <ThemedText themeColor="textSecondary">{user?.email ?? 'Authenticated user'}</ThemedText>
        </View>
      </View>

      <View style={styles.section}>
        <SectionLabel>Avatar color</SectionLabel>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Avatar color"
          style={[
            styles.swatches,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}>
          {AVATAR_ACCENTS.map((option) => {
            const selected = option.key === accent;
            return (
              <Pressable
                key={option.key}
                accessibilityRole="radio"
                accessibilityLabel={option.label}
                accessibilityState={{ checked: selected }}
                onPress={() => setAccent(option.key)}
                hitSlop={4}
                style={[
                  styles.swatchRing,
                  { borderColor: selected ? option.color : 'transparent' },
                ]}>
                <View style={[styles.swatch, { backgroundColor: option.color }]} />
              </Pressable>
            );
          })}
        </View>
        <ThemedText type="small" themeColor="textSecondary" style={styles.hint}>
          Saved on this device only.
        </ThemedText>
      </View>

      <View style={styles.section}>
        <SectionLabel>Details</SectionLabel>
        <Group>
          <Row
            icon={{ ios: 'at', android: 'alternate_email', web: 'alternate_email' }}
            tint={TINTS.blue}
            title="Username"
            subtitle={user?.username ? `@${user.username}` : 'Not set'}
            onPress={() => router.push('/edit-profile')}
            accessibilityLabel="Edit username"
          />
          <Row
            icon={{ ios: 'envelope', android: 'mail', web: 'mail' }}
            tint={TINTS.violet}
            title="Email"
            subtitle={user?.email ?? 'Unknown'}
            trailing={
              user ? (
                <Pill
                  label={user.emailVerified ? 'VERIFIED' : 'VERIFY'}
                  color={user.emailVerified ? TINTS.green : TINTS.amber}
                />
              ) : undefined
            }
            onPress={user && !user.emailVerified ? () => router.push('/verify-email') : undefined}
          />
          <Row
            icon={{ ios: 'calendar', android: 'calendar_month', web: 'calendar_month' }}
            tint={TINTS.green}
            title="Member since"
            subtitle={formatMemberSince(user?.createdAt)}
          />
        </Group>
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  hero: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
  },
  heroText: {
    alignItems: 'center',
    gap: 2,
  },
  heroName: {
    fontSize: 26,
    lineHeight: 32,
    fontWeight: '700',
  },
  section: {
    gap: Spacing.two + 2,
  },
  swatches: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: Spacing.three,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
  },
  swatchRing: {
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  hint: {
    paddingHorizontal: Spacing.two,
  },
});
