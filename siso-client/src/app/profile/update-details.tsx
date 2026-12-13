import { router } from 'expo-router';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { UPDATE_STATUS_LABEL, useAppUpdates } from '@/hooks/use-app-updates';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';

function formatDate(date: Date | null | undefined): string {
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : 'Unknown';
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText selectable style={[styles.rowValue, mono && styles.mono]}>
        {value}
      </ThemedText>
    </View>
  );
}

export default function UpdateDetailsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const contentWidth = useContentWidth();
  const updates = useAppUpdates();
  const { running, availableUpdate } = updates;

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/profile');
    }
  };

  const source = !updates.isSupported
    ? 'Not applicable'
    : running.isEmergencyLaunch
      ? 'Emergency fallback build'
      : running.isEmbeddedLaunch
        ? 'Built into the app (no update applied yet)'
        : 'Over-the-air update';

  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: Math.max(insets.top, Spacing.three),
            paddingLeft: Math.max(Spacing.three, insets.left),
            paddingRight: Math.max(Spacing.three, insets.right),
            borderBottomColor: theme.backgroundSelected,
          },
        ]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={handleBack}
          style={({ pressed }) => [styles.backButton, { borderColor: theme.text }, pressed && styles.pressed]}>
          <Icon name="arrow-left" size={20} color={theme.text} />
        </Pressable>
        <ThemedText accessibilityRole="header" style={styles.headerTitle}>
          Update details
        </ThemedText>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          contentWidth !== undefined && { width: contentWidth },
          {
            paddingBottom: Spacing.four + insets.bottom,
            paddingLeft: Math.max(Spacing.four, insets.left),
            paddingRight: Math.max(Spacing.four, insets.right),
          },
        ]}>
        <View style={[styles.statusCard, { backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Status
          </ThemedText>
          <ThemedText accessibilityLiveRegion="polite" style={styles.statusText}>
            {UPDATE_STATUS_LABEL[updates.status]}
          </ThemedText>
          {updates.status === 'downloading' && updates.downloadProgress !== null ? (
            <ThemedText type="small" themeColor="textSecondary">
              {Math.round(updates.downloadProgress * 100)}%
            </ThemedText>
          ) : null}
          {updates.error ? (
            <ThemedText type="small" accessibilityRole="alert" style={styles.errorText}>
              {updates.error.message}
            </ThemedText>
          ) : null}
          {!updates.isSupported ? (
            <ThemedText type="small" themeColor="textSecondary">
              Over-the-air updates only run in release builds of the iOS and Android apps, not on
              the web or in development builds.
            </ThemedText>
          ) : null}
        </View>

        {updates.isSupported ? (
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Check for updates"
              disabled={updates.isBusy}
              onPress={updates.checkForUpdate}
              style={({ pressed }) => [
                styles.button,
                { borderColor: theme.text },
                (pressed || updates.isBusy) && styles.pressed,
              ]}>
              {updates.status === 'checking' ? (
                <ActivityIndicator color={theme.text} />
              ) : (
                <ThemedText style={styles.buttonLabel}>Check for updates</ThemedText>
              )}
            </Pressable>

            {updates.canInstall ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Download and restart"
                disabled={updates.isBusy}
                onPress={updates.installAndRestart}
                style={({ pressed }) => [
                  styles.button,
                  { backgroundColor: theme.text, borderColor: theme.text },
                  (pressed || updates.isBusy) && styles.pressed,
                ]}>
                <ThemedText style={[styles.buttonLabel, { color: theme.background }]}>
                  {updates.status === 'ready' ? 'Restart to apply' : 'Download and restart'}
                </ThemedText>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
          Currently running
        </ThemedText>
        <View>
          <Row label="App version" value={updates.appVersion ?? 'Unknown'} />
          <Row label="Runtime version" value={running.runtimeVersion || 'Unknown'} />
          <Row label="Channel" value={running.channel || 'None'} />
          <Row label="Source" value={source} />
          <Row label="Update ID" value={running.updateId ?? 'None (embedded build)'} mono />
          <Row label="Published" value={formatDate(running.createdAt)} />
          {running.isEmergencyLaunch && running.emergencyLaunchReason ? (
            <Row label="Fallback reason" value={running.emergencyLaunchReason} />
          ) : null}
          <Row label="Last checked" value={updates.lastCheckedAt ? formatDate(updates.lastCheckedAt) : 'Not yet this session'} />
        </View>

        {availableUpdate ? (
          <>
            <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
              Available update
            </ThemedText>
            <View>
              <Row
                label="Type"
                value={availableUpdate.type === 'rollback' ? 'Rollback to the built-in version' : 'New update'}
              />
              <Row label="Update ID" value={availableUpdate.updateId ?? 'None'} mono />
              <Row label="Published" value={formatDate(availableUpdate.createdAt)} />
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
  },
  header: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '600',
  },
  content: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    gap: Spacing.three,
  },
  statusCard: {
    borderRadius: 14,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  statusText: {
    fontSize: 17,
    fontWeight: '600',
  },
  errorText: {
    color: '#DC2626',
    fontWeight: '500',
  },
  actions: {
    gap: Spacing.two,
  },
  button: {
    height: 48,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.7,
  },
  sectionLabel: {
    paddingLeft: Spacing.one,
    marginTop: Spacing.two,
  },
  row: {
    paddingVertical: Spacing.two + 2,
    gap: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowValue: {
    fontSize: 15,
    fontWeight: '500',
  },
  mono: {
    fontFamily: Fonts.mono,
    fontSize: 13,
  },
});
