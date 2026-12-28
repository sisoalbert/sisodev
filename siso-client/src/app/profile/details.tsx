import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AvatarBadge } from '@/components/avatar-badge';
import { Pressable } from '@/components/pressable';
import { DANGER, Group, Pill, Row, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { AuthApiError } from '@/lib/auth-api';
import { haptic } from '@/lib/haptics';
import { pickAvatarImage } from '@/lib/pick-avatar';

function formatMemberSince(value: string | undefined): string {
  if (!value) return 'Unknown';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Unknown'
    : date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

export default function ProfileScreen() {
  const theme = useTheme();
  const { user, updateAvatar } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      haptic('error');
      setError(
        err instanceof AuthApiError ? err.message : 'Something went wrong. Please try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleChoosePhoto = () =>
    run(async () => {
      const result = await pickAvatarImage();
      if (result.status === 'denied') {
        setError('Allow photo access in your device settings to choose a picture.');
        return;
      }
      if (result.status === 'picked') {
        await updateAvatar(result.image);
        haptic('success');
      }
    });

  const handleRemovePhoto = () => run(() => updateAvatar(null));

  return (
    <SubPage title="Profile details" subtitle="How you appear in the app.">
      <View style={styles.hero}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Change profile photo"
          disabled={busy}
          onPress={handleChoosePhoto}
          style={({ pressed }) => [styles.avatarButton, pressed && styles.pressed]}>
          <AvatarBadge
            username={user?.username}
            email={user?.email}
            imageUrl={user?.avatarUrl}
            size={120}
          />
          <View
            style={[
              styles.cameraBadge,
              { backgroundColor: theme.text, borderColor: theme.background },
            ]}>
            {busy ? (
              <ActivityIndicator size="small" color={theme.background} />
            ) : (
              <SymbolView
                name={{ ios: 'camera.fill', android: 'photo_camera', web: 'photo_camera' }}
                size={16}
                tintColor={theme.background}
              />
            )}
          </View>
        </Pressable>
        <View style={styles.heroText}>
          <ThemedText style={styles.heroName}>
            {user?.username ? `@${user.username}` : 'No username yet'}
          </ThemedText>
          <ThemedText themeColor="textSecondary">{user?.email ?? 'Authenticated user'}</ThemedText>
        </View>
      </View>

      <View style={styles.section}>
        <SectionLabel>Photo</SectionLabel>
        <Group>
          <Row
            icon={{
              ios: 'photo.on.rectangle',
              android: 'add_photo_alternate',
              web: 'add_photo_alternate',
            }}
            tint={TINTS.violet}
            title={user?.avatarUrl ? 'Change photo' : 'Choose photo'}
            subtitle="Pick a picture from your library"
            disabled={busy}
            onPress={handleChoosePhoto}
          />
          {user?.avatarUrl ? (
            <Row
              icon={{ ios: 'trash', android: 'delete', web: 'delete' }}
              title="Remove photo"
              subtitle="Go back to your initials"
              destructive
              disabled={busy}
              onPress={handleRemovePhoto}
            />
          ) : null}
        </Group>
        {error ? (
          <ThemedText type="small" accessibilityRole="alert" style={styles.error}>
            {error}
          </ThemedText>
        ) : null}
      </View>

      <View style={styles.section}>
        <SectionLabel>Details</SectionLabel>
        <Group>
          <Row
            icon={{ ios: 'at', android: 'alternate_email', web: 'alternate_email' }}
            tint={TINTS.blue}
            title="Username"
            subtitle={user?.username ? `@${user.username}` : 'Not set'}
            onPress={() => router.push('/profile/edit')}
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
  pressed: {
    opacity: 0.7,
  },
  avatarButton: {
    width: 120,
    height: 120,
  },
  cameraBadge: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  error: {
    color: DANGER,
    fontWeight: '500',
    paddingHorizontal: Spacing.two,
  },
});
