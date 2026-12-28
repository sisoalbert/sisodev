import { type Href, router } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, StyleSheet, View } from 'react-native';

import { Pressable } from '@/components/pressable';
import { DANGER, Group, Pill, Row, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { haptic } from '@/lib/haptics';
import { type AppNotification, type NotificationType, sendTestNotification } from '@/lib/notifications-api';
import {
  enablePushNotifications,
  getPushStatus,
  openNotificationSettings,
  type PushStatus,
} from '@/lib/push-notifications';
import { useNotificationsStore } from '@/store/notifications-store';

const TYPE_VISUAL: Record<NotificationType, { icon: SymbolViewProps['name']; tint: string }> = {
  chat: { icon: { ios: 'bubble.left.fill', android: 'chat_bubble', web: 'chat_bubble' }, tint: TINTS.blue },
  reminder: { icon: { ios: 'alarm.fill', android: 'alarm', web: 'alarm' }, tint: TINTS.violet },
  system: { icon: { ios: 'bell.fill', android: 'notifications', web: 'notifications' }, tint: TINTS.slate },
};

/** "now", "5m", "3h", "Yesterday", or a short date. */
function formatWhen(iso: string, now = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  if (hours < 48) return 'Yesterday';
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export default function NotificationsScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const {
    notifications,
    unreadCount,
    nextCursor,
    status,
    loadingMore,
    error,
    load,
    loadMore,
    markRead,
    markAllRead,
    remove,
    clear,
  } = useNotificationsStore();

  const [push, setPush] = useState<PushStatus | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (session) void load(session);
  }, [session, load]);

  useEffect(() => {
    let active = true;
    void getPushStatus().then((next) => {
      if (active) setPush(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleRefresh = useCallback(async () => {
    if (!session) return;
    haptic('tap');
    setRefreshing(true);
    const [nextPush] = await Promise.all([getPushStatus(), load(session)]);
    setPush(nextPush);
    setRefreshing(false);
  }, [session, load]);

  const handleEnable = async () => {
    if (!session || enabling) return;
    setEnabling(true);
    setMessage(null);
    try {
      const permission = await enablePushNotifications(session);
      if (permission === 'granted') {
        haptic('success');
        setMessage({ text: 'Notifications are on for this device.', error: false });
      } else if (permission === 'denied') {
        haptic('error');
        setMessage({ text: 'Notifications are blocked. Allow them to get alerts.', error: true });
      }
    } catch (e) {
      haptic('error');
      setMessage({ text: errorText(e, 'Could not turn on notifications.'), error: true });
    } finally {
      setPush(await getPushStatus());
      setEnabling(false);
    }
  };

  const handleTest = async () => {
    if (!session || testing) return;
    setTesting(true);
    setMessage(null);
    try {
      const { delivered } = await sendTestNotification(session);
      haptic('success');
      setMessage({
        text:
          delivered > 0
            ? `Test sent to ${delivered} ${delivered === 1 ? 'device' : 'devices'}.`
            : 'Test added to your list, but no device is set up to receive it yet.',
        error: false,
      });
      void load(session);
    } catch (e) {
      haptic('error');
      setMessage({ text: errorText(e, 'Could not send a test notification.'), error: true });
    } finally {
      setTesting(false);
    }
  };

  const handleOpen = (notification: AppNotification) => {
    if (!session) return;
    void markRead(session, notification.id);
    if (notification.url && notification.url !== '/profile/notifications') {
      router.push(notification.url as Href);
    }
  };

  const handleDelete = async (id: string) => {
    if (!session || busyId) return;
    setBusyId(id);
    try {
      await remove(session, id);
    } catch (e) {
      haptic('error');
      setMessage({ text: errorText(e, 'Could not delete the notification.'), error: true });
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAll = async () => {
    if (!session) return;
    try {
      await markAllRead(session);
    } catch (e) {
      haptic('error');
      setMessage({ text: errorText(e, 'Could not mark notifications as read.'), error: true });
    }
  };

  const handleClear = async () => {
    if (!session || busyId) return;
    setBusyId('all');
    try {
      await clear(session);
    } catch (e) {
      haptic('error');
      setMessage({ text: errorText(e, 'Could not clear notifications.'), error: true });
    } finally {
      setBusyId(null);
    }
  };

  const renderDeviceRow = () => {
    if (!push) {
      return (
        <Row
          icon={{ ios: 'bell', android: 'notifications', web: 'notifications' }}
          title="Push notifications"
          subtitle="Checking…"
        />
      );
    }
    switch (push.permission) {
      case 'granted':
        return (
          <Row
            icon={{ ios: 'bell.badge.fill', android: 'notifications_active', web: 'notifications_active' }}
            tint={TINTS.green}
            title="Push notifications"
            subtitle="On for this device"
            trailing={<Pill label="ON" color={TINTS.green} />}
          />
        );
      case 'undetermined':
        return (
          <Row
            icon={{ ios: 'bell', android: 'notifications', web: 'notifications' }}
            tint={TINTS.blue}
            title="Turn on notifications"
            subtitle="Get alerts for new messages and reminders"
            disabled={enabling}
            trailing={enabling ? <ActivityIndicator color={theme.text} /> : undefined}
            onPress={handleEnable}
          />
        );
      case 'denied':
        return (
          <Row
            icon={{ ios: 'bell.slash', android: 'notifications_off', web: 'notifications_off' }}
            tint={TINTS.amber}
            title="Notifications are blocked"
            subtitle={push.hint}
            onPress={push.canOpenSettings ? openNotificationSettings : undefined}
          />
        );
      case 'unsupported':
        return (
          <Row
            icon={{ ios: 'bell.slash', android: 'notifications_off', web: 'notifications_off' }}
            title="Not available here"
            subtitle={push.hint}
          />
        );
    }
  };

  const renderNotification = (notification: AppNotification) => {
    const visual = TYPE_VISUAL[notification.type] ?? TYPE_VISUAL.system;
    const unread = notification.readAt === null;
    const isBusy = busyId === notification.id;
    const extra =
      notification.type === 'chat' && notification.count > 1 ? ` · ${notification.count} messages` : '';

    return (
      <View key={notification.id} style={styles.item}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${unread ? 'Unread: ' : ''}${notification.title}. ${notification.body}`}
          onPress={() => handleOpen(notification)}
          style={({ pressed }) => [styles.itemMain, pressed && styles.pressed]}>
          <View style={[styles.itemIcon, { backgroundColor: `${visual.tint}26` }]}>
            <SymbolView name={visual.icon} size={18} tintColor={visual.tint} weight="medium" />
          </View>
          <View style={styles.itemText}>
            <View style={styles.itemTitleRow}>
              <ThemedText numberOfLines={1} style={[styles.itemTitle, unread && styles.itemTitleUnread]}>
                {notification.title}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {formatWhen(notification.createdAt)}
              </ThemedText>
            </View>
            {notification.body || extra ? (
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                {notification.body}
                {extra}
              </ThemedText>
            ) : null}
          </View>
          {unread ? <View style={[styles.unreadDot, { backgroundColor: TINTS.blue }]} /> : null}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Delete notification ${notification.title}`}
          disabled={isBusy}
          onPress={() => handleDelete(notification.id)}
          hitSlop={8}
          style={({ pressed }) => [styles.deleteButton, (pressed || isBusy) && styles.pressed]}>
          {isBusy ? (
            <ActivityIndicator size="small" color={theme.textSecondary} />
          ) : (
            <SymbolView
              name={{ ios: 'xmark', android: 'close', web: 'close' }}
              size={14}
              tintColor={theme.textSecondary}
              weight="semibold"
            />
          )}
        </Pressable>
      </View>
    );
  };

  return (
    <SubPage
      title="Notifications"
      subtitle="Alerts from your chats and reminders."
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}>
      <View style={styles.section}>
        <SectionLabel>This device</SectionLabel>
        <Group>
          {renderDeviceRow()}
          <Row
            icon={{ ios: 'paperplane', android: 'send', web: 'send' }}
            tint={TINTS.violet}
            title="Send a test notification"
            subtitle="To every device signed in to this account"
            disabled={testing}
            trailing={testing ? <ActivityIndicator color={theme.text} /> : undefined}
            onPress={handleTest}
          />
        </Group>
        {message ? (
          <ThemedText
            accessibilityRole={message.error ? 'alert' : undefined}
            type="small"
            themeColor={message.error ? undefined : 'textSecondary'}
            style={[styles.message, message.error && styles.errorText]}>
            {message.text}
          </ThemedText>
        ) : null}
      </View>

      <View style={styles.section}>
        <SectionLabel
          action={
            unreadCount > 0 ? (
              <Pressable accessibilityRole="button" onPress={handleMarkAll} hitSlop={8}>
                <ThemedText type="smallBold" style={{ color: TINTS.blue }}>
                  Mark all read
                </ThemedText>
              </Pressable>
            ) : null
          }>
          {unreadCount > 0 ? `Recent · ${unreadCount} unread` : 'Recent'}
        </SectionLabel>

        {status === 'loading' && notifications.length === 0 ? (
          <ActivityIndicator color={theme.text} style={styles.centered} />
        ) : null}

        {status === 'error' && notifications.length === 0 ? (
          <View style={styles.centered}>
            <ThemedText type="small" style={styles.errorText}>
              {error ?? 'Could not load your notifications'}
            </ThemedText>
            <Pressable
              accessibilityRole="button"
              onPress={() => session && load(session)}
              style={[styles.retryButton, { borderColor: theme.text }]}>
              <ThemedText type="smallBold">Try again</ThemedText>
            </Pressable>
          </View>
        ) : null}

        {status === 'ready' && notifications.length === 0 ? (
          <View
            style={[
              styles.empty,
              { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
            ]}>
            <SymbolView
              name={{ ios: 'bell', android: 'notifications', web: 'notifications' }}
              size={28}
              tintColor={theme.textSecondary}
            />
            <ThemedText style={styles.emptyTitle}>No notifications yet</ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.emptyText}>
              New messages and reminders show up here.
            </ThemedText>
          </View>
        ) : null}

        {notifications.length > 0 ? <Group>{notifications.map(renderNotification)}</Group> : null}

        {nextCursor ? (
          <Pressable
            accessibilityRole="button"
            disabled={loadingMore}
            onPress={() => session && loadMore(session)}
            style={({ pressed }) => [
              styles.moreButton,
              { borderColor: theme.backgroundSelected },
              (pressed || loadingMore) && styles.pressed,
            ]}>
            {loadingMore ? (
              <ActivityIndicator color={theme.text} />
            ) : (
              <ThemedText type="smallBold">Load more</ThemedText>
            )}
          </Pressable>
        ) : null}

        {notifications.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            haptic="warning"
            disabled={busyId !== null}
            onPress={handleClear}
            style={({ pressed }) => [styles.clearButton, (pressed || busyId === 'all') && styles.pressed]}>
            <ThemedText type="smallBold" style={{ color: DANGER }}>
              Clear all notifications
            </ThemedText>
          </Pressable>
        ) : null}
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two + 2,
  },
  pressed: {
    opacity: 0.6,
  },
  message: {
    paddingHorizontal: Spacing.two,
  },
  errorText: {
    color: DANGER,
  },
  centered: {
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.four,
  },
  retryButton: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: 999,
    borderWidth: 1,
  },
  empty: {
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.five,
    paddingHorizontal: Spacing.four,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyTitle: {
    fontWeight: '600',
  },
  emptyText: {
    textAlign: 'center',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: Spacing.two,
  },
  itemMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingLeft: 16,
    paddingRight: Spacing.one,
  },
  itemIcon: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemText: {
    flex: 1,
    gap: 2,
  },
  itemTitleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: Spacing.two,
  },
  itemTitle: {
    flex: 1,
    fontSize: 16,
  },
  itemTitleUnread: {
    fontWeight: '700',
  },
  unreadDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  deleteButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  moreButton: {
    alignItems: 'center',
    paddingVertical: Spacing.three,
    borderRadius: 999,
    borderWidth: 1,
  },
  clearButton: {
    alignSelf: 'center',
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
  },
});
