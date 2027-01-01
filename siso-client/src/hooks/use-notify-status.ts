import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { type AlarmStatus, getAlarmStatus } from '@/lib/alarms';
import { getPushStatus, type PushStatus } from '@/lib/push-notifications';

export type NotifyStatus = { push: PushStatus; alarm: AlarmStatus };

/**
 * Whether this device can get push notifications and ring alarms; `null` until it is known.
 * Read again when the app comes back, because the user may have allowed them in Settings.
 */
export function useNotifyStatus(): { status: NotifyStatus | null; refresh: () => Promise<void> } {
  const [status, setStatus] = useState<NotifyStatus | null>(null);

  const refresh = useCallback(async () => {
    const [push, alarm] = await Promise.all([getPushStatus(), getAlarmStatus()]);
    setStatus({ push, alarm });
  }, []);

  useEffect(() => {
    let active = true;
    const read = () => {
      Promise.all([getPushStatus(), getAlarmStatus()])
        .then(([push, alarm]) => {
          if (active) setStatus({ push, alarm });
        })
        .catch(() => {});
    };
    read();
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') read();
    });
    return () => {
      active = false;
      appState.remove();
    };
  }, []);

  return { status, refresh };
}
