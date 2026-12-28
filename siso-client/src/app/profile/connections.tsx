import type { SymbolViewProps } from 'expo-symbols';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, StyleSheet, View } from 'react-native';

import { Pressable } from '@/components/pressable';
import { DANGER, Group, Pill, Row, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { type Connection, listConnections, revokeConnection } from '@/lib/connections-api';
import { haptic } from '@/lib/haptics';

const PLATFORM_VISUAL: Record<
  Connection['platform'],
  { icon: SymbolViewProps['name']; tint: string }
> = {
  ios: { icon: { ios: 'iphone', android: 'smartphone', web: 'smartphone' }, tint: TINTS.blue },
  android: { icon: { ios: 'iphone', android: 'smartphone', web: 'smartphone' }, tint: TINTS.green },
  web: { icon: { ios: 'globe', android: 'language', web: 'language' }, tint: TINTS.violet },
  unknown: { icon: { ios: 'desktopcomputer', android: 'devices', web: 'devices' }, tint: TINTS.slate },
};

const DAY_MS = 24 * 60 * 60 * 1000;

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** The server records activity at most hourly, so anything recent is "in the last hour". */
function formatLastActive(iso: string): string {
  const age = Date.now() - Date.parse(iso);
  const hours = Math.floor(age / (60 * 60 * 1000));
  if (hours < 1) return 'Active in the last hour';
  if (age < DAY_MS) return `Active ${hours}h ago`;
  const days = Math.floor(age / DAY_MS);
  if (days < 7) return days === 1 ? 'Active yesterday' : `Active ${days} days ago`;
  return `Active ${formatDate(iso)}`;
}

function describe(connection: Connection): string {
  return [
    connection.current ? 'Active now' : formatLastActive(connection.lastSeenAt),
    `Signed in ${formatDate(connection.createdAt)}`,
    connection.pushEnabled ? 'Notifications on' : 'Notifications off',
  ].join(' · ');
}

export default function ConnectionsScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /** The device waiting for a second tap to be signed out. */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const next = await listConnections(session);
      setConnections(next);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your devices.');
    }
  }, [session]);

  useEffect(() => {
    // State is only set after the request, never during the effect itself.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const handleRefresh = async () => {
    haptic('tap');
    setRefreshing(true);
    setConfirmingId(null);
    await load();
    setRefreshing(false);
  };

  const handleRevoke = async (connection: Connection) => {
    if (!session || revokingId) return;
    if (confirmingId !== connection.id) {
      setConfirmingId(connection.id);
      return;
    }
    setRevokingId(connection.id);
    setError(null);
    try {
      await revokeConnection(session, connection.id);
      haptic('success');
      setConnections((list) => list?.filter((item) => item.id !== connection.id) ?? null);
    } catch (e) {
      haptic('error');
      setError(e instanceof Error ? e.message : 'Could not sign that device out.');
    } finally {
      setRevokingId(null);
      setConfirmingId(null);
    }
  };

  const current = connections?.filter((item) => item.current) ?? [];
  const others = connections?.filter((item) => !item.current) ?? [];

  const renderOther = (connection: Connection) => {
    const visual = PLATFORM_VISUAL[connection.platform];
    const confirming = confirmingId === connection.id;
    const revoking = revokingId === connection.id;
    return (
      <Row
        key={connection.id}
        icon={visual.icon}
        tint={visual.tint}
        title={connection.name}
        subtitle={confirming ? 'Tap again to sign this device out' : describe(connection)}
        accessibilityLabel={
          confirming
            ? `Confirm signing out ${connection.name}`
            : `Sign out ${connection.name}. ${describe(connection)}`
        }
        disabled={revokingId !== null}
        trailing={
          revoking ? (
            <ActivityIndicator size="small" color={DANGER} />
          ) : (
            <ThemedText type="smallBold" style={styles.danger}>
              {confirming ? 'Confirm' : 'Sign out'}
            </ThemedText>
          )
        }
        onPress={() => handleRevoke(connection)}
      />
    );
  };

  return (
    <SubPage
      title="Connections"
      subtitle="Devices signed in to your account."
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}>
      {error ? (
        <View style={styles.errorBox}>
          <ThemedText accessibilityRole="alert" type="small" style={styles.danger}>
            {error}
          </ThemedText>
          {connections === null ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void load()}
              style={({ pressed }) => [
                styles.retryButton,
                { borderColor: theme.text },
                pressed && styles.pressed,
              ]}>
              <ThemedText type="smallBold">Try again</ThemedText>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {connections === null && !error ? <ActivityIndicator color={theme.text} /> : null}

      {current.length > 0 ? (
        <View style={styles.section}>
          <SectionLabel>This device</SectionLabel>
          <Group>
            {current.map((connection) => (
              <Row
                key={connection.id}
                icon={PLATFORM_VISUAL[connection.platform].icon}
                tint={PLATFORM_VISUAL[connection.platform].tint}
                title={connection.name}
                subtitle={describe(connection)}
                trailing={<Pill label="THIS DEVICE" color={TINTS.green} />}
              />
            ))}
          </Group>
        </View>
      ) : null}

      {connections !== null ? (
        <View style={styles.section}>
          <SectionLabel>
            {others.length > 0 ? `Other devices · ${others.length}` : 'Other devices'}
          </SectionLabel>
          {others.length > 0 ? (
            <Group>{others.map(renderOther)}</Group>
          ) : (
            <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
              You are not signed in anywhere else.
            </ThemedText>
          )}
          {others.length > 0 ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
              Don’t recognise a device? Sign it out, then change your password.
            </ThemedText>
          ) : null}
        </View>
      ) : null}
    </SubPage>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two + 2,
  },
  note: {
    paddingHorizontal: Spacing.two,
  },
  errorBox: {
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  danger: {
    color: DANGER,
  },
  retryButton: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: 999,
    borderWidth: 1,
  },
  pressed: {
    opacity: 0.7,
  },
});
