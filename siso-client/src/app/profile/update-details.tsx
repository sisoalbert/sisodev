import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Pressable } from '@/components/pressable';
import { DANGER, Pill, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Fonts, Spacing } from '@/constants/theme';
import { type UpdateStatus, useAppUpdates } from '@/hooks/use-app-updates';
import { useTheme } from '@/hooks/use-theme';

function formatShortDate(date: Date | null | undefined): string {
  if (!date || Number.isNaN(date.getTime())) return 'Unknown';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function DetailRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.detailRow, { borderTopColor: theme.backgroundSelected }]}>
      <ThemedText type="small" themeColor="textSecondary" style={styles.detailLabel}>
        {label}
      </ThemedText>
      <ThemedText
        selectable
        numberOfLines={mono ? 2 : 1}
        style={[styles.detailValue, mono && styles.mono]}>
        {value}
      </ThemedText>
    </View>
  );
}

const STATUS_VISUAL: Record<UpdateStatus, { icon: SymbolViewProps['name']; tint: string }> = {
  web: {
    icon: { ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' },
    tint: TINTS.blue,
  },
  unsupported: {
    icon: { ios: 'hammer', android: 'build', web: 'build' },
    tint: TINTS.slate,
  },
  idle: {
    icon: { ios: 'arrow.triangle.2.circlepath', android: 'system_update', web: 'system_update' },
    tint: TINTS.blue,
  },
  checking: {
    icon: { ios: 'arrow.triangle.2.circlepath', android: 'system_update', web: 'system_update' },
    tint: TINTS.blue,
  },
  available: {
    icon: { ios: 'arrow.down.circle', android: 'download', web: 'download' },
    tint: TINTS.green,
  },
  downloading: {
    icon: { ios: 'arrow.down.circle', android: 'download', web: 'download' },
    tint: TINTS.blue,
  },
  ready: {
    icon: { ios: 'checkmark.circle', android: 'check_circle', web: 'check_circle' },
    tint: TINTS.green,
  },
  upToDate: {
    icon: { ios: 'checkmark.circle', android: 'check_circle', web: 'check_circle' },
    tint: TINTS.green,
  },
  error: {
    icon: { ios: 'exclamationmark.triangle', android: 'error', web: 'error' },
    tint: TINTS.red,
  },
};

export default function UpdateDetailsScreen() {
  const theme = useTheme();
  const updates = useAppUpdates();
  const { running, availableUpdate } = updates;
  const [showDetails, setShowDetails] = useState(false);

  const visual = STATUS_VISUAL[updates.status];

  const handleRefreshWeb = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  let heading: string;
  let description: string;

  switch (updates.status) {
    case 'web':
      heading = 'Refresh to update';
      description = 'You’re on the web — just refresh the page to get the latest version.';
      break;
    case 'unsupported':
      heading = 'Development build';
      description =
        'Over-the-air updates are turned off in development builds. Install a release build to check for updates.';
      break;
    case 'checking':
      heading = 'Checking for updates…';
      description = 'Looking for a newer version of the app.';
      break;
    case 'downloading':
      heading =
        updates.downloadProgress !== null
          ? `Downloading… ${Math.round(updates.downloadProgress * 100)}%`
          : 'Downloading update…';
      description = 'Keep the app open until the download finishes.';
      break;
    case 'ready':
      heading = 'Ready to restart';
      description = 'The update is downloaded. Restart the app to finish applying it.';
      break;
    case 'available':
      heading = 'Update available';
      description =
        availableUpdate?.type === 'rollback'
          ? 'A fix to restore the built-in version is ready to install.'
          : 'A newer version is ready to download and install.';
      break;
    case 'upToDate':
      heading = 'You’re up to date';
      description = updates.lastCheckedAt
        ? `Last checked ${formatShortDate(updates.lastCheckedAt)}.`
        : 'You have the latest version installed.';
      break;
    case 'error':
      heading = 'Couldn’t check for updates';
      description = updates.error?.message || 'Check your connection and try again.';
      break;
    case 'idle':
    default:
      heading = 'Check for updates';
      description = 'See if a newer version of the app is ready to install.';
      break;
  }

  const source = running.isEmergencyLaunch
    ? 'Emergency fallback'
    : running.isEmbeddedLaunch
      ? 'Built-in'
      : 'Over-the-air';

  const primaryActionLabel = updates.canInstall
    ? updates.status === 'ready'
      ? 'Restart to apply'
      : 'Download & restart'
    : updates.status === 'checking'
      ? 'Checking…'
      : updates.status === 'downloading'
        ? 'Downloading…'
        : 'Check for updates';

  return (
    <SubPage title="App updates">
      <View
        style={[
          styles.card,
          { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
        ]}>
        <View style={styles.cardHeader}>
          <View style={[styles.iconBadge, { backgroundColor: `${visual.tint}26` }]}>
            <SymbolView name={visual.icon} size={22} tintColor={visual.tint} weight="medium" />
          </View>
          <View style={styles.cardHeaderText}>
            <View style={styles.headingRow}>
              <ThemedText accessibilityLiveRegion="polite" style={styles.heading}>
                {heading}
              </ThemedText>
              {updates.appVersion ? (
                <Pill label={`v${updates.appVersion}`} color={TINTS.slate} />
              ) : null}
            </View>
            <ThemedText
              type="small"
              themeColor={updates.status === 'error' ? undefined : 'textSecondary'}
              accessibilityRole={updates.status === 'error' ? 'alert' : undefined}
              style={[styles.description, updates.status === 'error' && styles.errorText]}>
              {description}
            </ThemedText>
          </View>
        </View>

        {updates.isWeb ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh page"
            onPress={handleRefreshWeb}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: theme.text },
              pressed && styles.pressed,
            ]}>
            <SymbolView
              name={{ ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' }}
              size={16}
              tintColor={theme.background}
              weight="semibold"
            />
            <ThemedText style={[styles.primaryButtonLabel, { color: theme.background }]}>
              Refresh page
            </ThemedText>
          </Pressable>
        ) : updates.isSupported ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={primaryActionLabel}
            disabled={updates.isBusy}
            onPress={updates.canInstall ? updates.installAndRestart : updates.checkForUpdate}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: theme.text },
              (pressed || updates.isBusy) && styles.pressed,
            ]}>
            {updates.isBusy ? <ActivityIndicator size="small" color={theme.background} /> : null}
            <ThemedText style={[styles.primaryButtonLabel, { color: theme.background }]}>
              {primaryActionLabel}
            </ThemedText>
          </Pressable>
        ) : null}
      </View>

      {updates.isSupported ? (
        <View
          style={[
            styles.detailsCard,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showDetails }}
            onPress={() => setShowDetails((open) => !open)}
            style={({ pressed }) => [styles.detailsToggle, pressed && styles.pressed]}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              Technical details
            </ThemedText>
            <SymbolView
              name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
              size={14}
              weight="semibold"
              tintColor={theme.textSecondary}
              style={{ transform: [{ rotate: showDetails ? '90deg' : '0deg' }] }}
            />
          </Pressable>

          {showDetails ? (
            <View style={styles.detailsBody}>
              <DetailRow label="App version" value={updates.appVersion ?? 'Unknown'} />
              <DetailRow
                label="Last checked"
                value={updates.lastCheckedAt ? formatShortDate(updates.lastCheckedAt) : 'Not checked yet'}
              />
              <DetailRow label="Runtime" value={running.runtimeVersion || 'Unknown'} />
              <DetailRow label="Channel" value={running.channel || 'None'} />
              <DetailRow label="Source" value={source} />
              <DetailRow label="Update ID" value={running.updateId ?? 'Embedded'} mono />
              {running.createdAt ? (
                <DetailRow label="Published" value={formatShortDate(running.createdAt)} />
              ) : null}
              {running.isEmergencyLaunch && running.emergencyLaunchReason ? (
                <DetailRow label="Fallback reason" value={running.emergencyLaunchReason} />
              ) : null}
              {availableUpdate ? (
                <>
                  <DetailRow
                    label="Available"
                    value={availableUpdate.type === 'rollback' ? 'Rollback' : 'New update'}
                  />
                  <DetailRow
                    label="Available ID"
                    value={availableUpdate.updateId ?? 'None'}
                    mono
                  />
                  {availableUpdate.createdAt ? (
                    <DetailRow
                      label="Available date"
                      value={formatShortDate(availableUpdate.createdAt)}
                    />
                  ) : null}
                </>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </SubPage>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
  },
  iconBadge: {
    width: 44,
    height: 44,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardHeaderText: {
    flex: 1,
    gap: 4,
  },
  headingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  heading: {
    flexShrink: 1,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
  },
  description: {
    lineHeight: 20,
  },
  errorText: {
    color: DANGER,
  },
  primaryButton: {
    height: 46,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
  },
  primaryButtonLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.7,
  },
  detailsCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  detailsToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
  },
  detailsBody: {
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.one,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  detailLabel: {
    flexShrink: 0,
  },
  detailValue: {
    flex: 1,
    textAlign: 'right',
    fontSize: 14,
    fontWeight: '500',
  },
  mono: {
    fontFamily: Fonts.mono,
    fontSize: 12,
  },
});
