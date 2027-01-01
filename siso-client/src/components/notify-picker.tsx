import { type ReactNode, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';

import { Pressable } from '@/components/pressable';
import { SegmentedControl } from '@/components/segmented-control';
import { DANGER, SectionLabel, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import type { NotifyStatus } from '@/hooks/use-notify-status';
import { useTheme } from '@/hooks/use-theme';
import { enableAlarms, openAlarmSettings, openFullScreenAlarmSettings } from '@/lib/alarms';
import { haptic } from '@/lib/haptics';
import { enablePushNotifications, openNotificationSettings } from '@/lib/push-notifications';
import type { ReminderNotify } from '@/lib/reminders-api';

const LABEL: Record<ReminderNotify, string> = {
  all: 'Both',
  push: 'Push',
  alarm: 'Alarm',
  email: 'Email',
};

type NotifyPickerProps = {
  value: ReminderNotify;
  /** What the reminder being edited uses now: it stays on offer, whatever this device can do. */
  current?: ReminderNotify;
  /** `null` while it is being read. */
  status: NotifyStatus | null;
  onChange: (value: ReminderNotify) => void;
  /** Reads `status` again after the user was asked for permission. */
  onRefresh: () => Promise<void>;
};

/** Push notification, alarm or email, with a way to allow the first two on this device. */
export function NotifyPicker({ value, current, status, onChange, onRefresh }: NotifyPickerProps) {
  const theme = useTheme();
  const { session, user } = useSession();
  const [isAsking, setIsAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isWeb = Platform.OS === 'web';
  const isPushOn = status?.push.permission === 'granted';

  // The phone app always offers push and alarms, and says how to allow them. A browser only offers
  // push once it has it, and never alarms: it cannot ring when its tab is closed.
  const options = (['all', 'push', 'alarm', 'email'] as const)
    .filter((type) => {
      if (type === current || type === 'email') return true;
      if (type === 'push') return !isWeb || isPushOn;
      return type === 'alarm' && !isWeb;
    })
    .map((type) => ({ value: type, label: LABEL[type] }));

  const ask = async (request: (token: string) => Promise<unknown>) => {
    if (!session || isAsking) return;
    setIsAsking(true);
    setError(null);
    try {
      await request(session);
    } catch (e) {
      haptic('error');
      setError(e instanceof Error ? e.message : 'Could not turn it on. Try again.');
    } finally {
      await onRefresh().catch(() => {});
      setIsAsking(false);
    }
  };

  const renderAction = (label: string, onPress: () => void) => (
    <Pressable
      accessibilityRole="button"
      disabled={isAsking}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        { borderColor: theme.text },
        (pressed || isAsking) && styles.pressed,
      ]}>
      {isAsking ? (
        <ActivityIndicator size="small" color={theme.text} />
      ) : (
        <ThemedText type="smallBold">{label}</ThemedText>
      )}
    </Pressable>
  );

  const renderNotice = (title: string, text: string, action: ReactNode) => (
    <View
      style={[
        styles.notice,
        { backgroundColor: `${TINTS.amber}1f`, borderColor: `${TINTS.amber}66` },
      ]}>
      <ThemedText type="smallBold">{title}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {text}
      </ThemedText>
      {action}
    </View>
  );

  const renderHint = (text: string) => (
    <ThemedText type="small" themeColor="textSecondary">
      {text}
    </ThemedText>
  );

  const renderPush = () => {
    const push = status?.push;
    switch (push?.permission) {
      case 'undetermined':
        return renderNotice(
          'Push notifications are not allowed yet',
          'Allow them on this device, or pick another type.',
          renderAction('Allow notifications', () => void ask(enablePushNotifications))
        );
      case 'denied':
        return renderNotice(
          'Push notifications are blocked',
          `${push.hint ?? 'Allow them in Settings.'} Or pick another type.`,
          push.canOpenSettings ? renderAction('Open Settings', openNotificationSettings) : null
        );
      case 'unsupported':
        return renderNotice(
          'You have no push notifications here',
          `${push.hint ?? ''} Pick another type.`.trim(),
          null
        );
      default:
        return renderHint('You get a push notification on your devices.');
    }
  };

  const renderAlarm = () => {
    if (isWeb) {
      return renderHint(
        'It rings on your phone. After a change here, open Siso on your phone to update the alarm.'
      );
    }
    const alarm = status?.alarm;
    switch (alarm?.permission) {
      case 'undetermined':
        return renderNotice(
          'Alarms are not allowed yet',
          Platform.OS === 'android'
            ? 'Turn on "Alarms & reminders" for Siso, or pick another type.'
            : 'Allow Siso to ring alarms, or pick another type.',
          renderAction('Allow alarms', () => void ask(enableAlarms))
        );
      case 'denied':
        return renderNotice(
          'Alarms are blocked',
          `${alarm.hint ?? 'Allow them in Settings.'} Or pick another type.`,
          renderAction('Open Settings', openAlarmSettings)
        );
      case 'unsupported':
        return renderNotice(
          'Alarms are not available here',
          `${alarm.hint ?? ''} Pick another type.`.trim(),
          null
        );
      default:
        return (
          <>
            {renderHint('Your phone rings until you stop it, also when Siso is closed.')}
            {alarm && !alarm.canShowFullScreen
              ? renderNotice(
                  'Show alarms on the lock screen',
                  'The alarm rings, but Android only shows a small banner until you allow full screen.',
                  renderAction('Allow full screen', openFullScreenAlarmSettings)
                )
              : null}
          </>
        );
    }
  };

  return (
    <View style={styles.field}>
      <SectionLabel>Notification type</SectionLabel>
      {options.length > 1 ? (
        <SegmentedControl<ReminderNotify>
          label="Notification type"
          options={options}
          value={value}
          onChange={(next) => {
            setError(null);
            onChange(next);
          }}
        />
      ) : null}
      {value === 'push' ? renderPush() : null}
      {value === 'alarm' ? renderAlarm() : null}
      {value === 'email' ? renderHint(user ? `We email it to ${user.email}.` : 'We email it to you.') : null}
      {value === 'all' ? renderHint('You get an email and a push notification.') : null}
      {isWeb && status?.push.permission === 'undetermined' ? (
        <Pressable
          accessibilityRole="button"
          disabled={isAsking}
          onPress={() => void ask(enablePushNotifications)}
          style={({ pressed }) => (pressed || isAsking) && styles.pressed}>
          <ThemedText type="smallBold" style={{ color: TINTS.blue }}>
            Turn on push notifications in this browser
          </ThemedText>
        </Pressable>
      ) : null}
      {error ? (
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    gap: Spacing.two,
  },
  notice: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  action: {
    alignSelf: 'flex-start',
    marginTop: Spacing.two,
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: DANGER,
  },
});
