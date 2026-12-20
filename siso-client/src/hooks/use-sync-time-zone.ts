import { useEffect } from 'react';

import { deviceTimeZone, saveTimeZone } from '@/lib/reminders-api';

/**
 * Sends the device's time zone to the server once per signed-in session, so agents can schedule
 * reminders in local time ("3pm" means 3pm where you are). The server skips the write when the
 * zone has not changed. Failures are ignored: the next start tries again.
 */
export function useSyncTimeZone(session: string | null) {
  useEffect(() => {
    if (!session) return;
    const zone = deviceTimeZone();
    if (!zone) return;
    saveTimeZone(session, zone).catch(() => {});
  }, [session]);
}
