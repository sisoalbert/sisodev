import { buildWebPushRequest } from "./web-push.ts";

/**
 * Push delivery: Expo push tokens (iOS/Android, through Expo's push service, which forwards to
 * APNs/FCM) and browser Web Push subscriptions (VAPID + aes128gcm, see web-push.ts).
 *
 * Nothing here throws for a delivery problem: failures are logged, and devices that the push
 * service reports as gone are deleted so the next notification skips them.
 */

export const EXPO_PUSH_SEND_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_PUSH_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
/** Expo accepts at most 100 messages per send request and 1000 ids per receipts request. */
const EXPO_SEND_CHUNK = 100;
const EXPO_RECEIPTS_CHUNK = 1000;
/** Receipts are ready about 15 minutes after sending and kept by Expo for 24 hours. */
const RECEIPT_DELAY_MS = 15 * 60 * 1000;
const TICKET_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Web Push services keep an undelivered message for at most this long. */
const WEB_PUSH_TTL_SECONDS = 24 * 60 * 60;

export type PushEnv = Pick<
  Cloudflare.Env,
  "DB" | "VAPID_PUBLIC_KEY" | "VAPID_PRIVATE_KEY" | "VAPID_SUBJECT"
> & {
  /** Optional secret (not declared in cloudflare.config.ts, so deploys never require it). */
  EXPO_ACCESS_TOKEN?: string;
};

export type PushDeviceRow = {
  id: string;
  user_id: string;
  kind: "expo" | "web";
  token: string;
  p256dh: string | null;
  auth: string | null;
  platform: "ios" | "android" | "web";
};

/** What every device receives; `data` travels with it so a tap can open the right screen. */
export type PushMessage = {
  userId: string;
  notificationId: string;
  title: string;
  body: string;
  url: string | null;
  /** Replaces an earlier notification with the same tag on the device (one per chat). */
  tag: string;
  /** Unread count, shown as the app icon badge on iOS and sent to the web service worker. */
  badge: number;
  channelId: "default" | "chat";
};

export type PushResult = { expo: number; web: number; removed: number };

type ExpoTicket =
  | { status: "ok"; id: string }
  | { status: "error"; message?: string; details?: { error?: string } };

type ExpoReceipt = { status: "ok" } | { status: "error"; message?: string; details?: { error?: string } };

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/**
 * Sends each message to every device of its user. Devices of expired sessions are skipped.
 * Expo messages for all users go out in as few requests as possible (100 per request), so a
 * cron run that notifies many users stays within the Worker subrequest limit.
 */
export async function sendPush(env: PushEnv, messages: PushMessage[], now: Date): Promise<PushResult> {
  const result: PushResult = { expo: 0, web: 0, removed: 0 };
  if (messages.length === 0) {
    return result;
  }

  const userIds = [...new Set(messages.map((message) => message.userId))];
  const { results: devices } = await env.DB.prepare(
    `SELECT d.id, d.user_id, d.kind, d.token, d.p256dh, d.auth, d.platform
       FROM push_devices d JOIN sessions s ON s.id = d.session_id
      WHERE d.user_id IN (SELECT value FROM json_each(?1)) AND s.expires_at > ?2`
  )
    .bind(JSON.stringify(userIds), now.toISOString())
    .all<PushDeviceRow>();
  if (devices.length === 0) {
    return result;
  }

  const byUser = new Map<string, PushDeviceRow[]>();
  for (const device of devices) {
    const list = byUser.get(device.user_id) ?? [];
    list.push(device);
    byUser.set(device.user_id, list);
  }

  const expoSends: { device: PushDeviceRow; message: PushMessage }[] = [];
  const webSends: { device: PushDeviceRow; message: PushMessage }[] = [];
  for (const message of messages) {
    for (const device of byUser.get(message.userId) ?? []) {
      (device.kind === "expo" ? expoSends : webSends).push({ device, message });
    }
  }

  const deadDeviceIds = new Set<string>();
  const tickets: { id: string; deviceId: string }[] = [];

  const [expoOutcome, webOutcome] = await Promise.all([
    sendExpo(env, expoSends, deadDeviceIds, tickets),
    sendWeb(env, webSends, deadDeviceIds),
  ]);
  result.expo = expoOutcome;
  result.web = webOutcome;
  result.removed = deadDeviceIds.size;

  const nowIso = now.toISOString();
  const writes = [
    ...[...deadDeviceIds].map((id) => env.DB.prepare("DELETE FROM push_devices WHERE id = ?1").bind(id)),
    ...tickets
      .filter((ticket) => !deadDeviceIds.has(ticket.deviceId))
      .map((ticket) =>
        env.DB.prepare(
          "INSERT OR IGNORE INTO push_tickets (id, device_id, created_at) VALUES (?1, ?2, ?3)"
        ).bind(ticket.id, ticket.deviceId, nowIso)
      ),
  ];
  if (writes.length > 0) {
    try {
      await env.DB.batch(writes);
    } catch (error) {
      logError("push_bookkeeping_failed", error);
    }
  }

  return result;
}

function expoMessage(device: PushDeviceRow, message: PushMessage) {
  return {
    to: device.token,
    title: message.title,
    body: message.body,
    data: { notificationId: message.notificationId, url: message.url },
    sound: "default",
    badge: message.badge,
    channelId: message.channelId,
    // Groups a conversation's notifications together on iOS.
    threadId: message.tag,
    priority: "high",
  };
}

async function sendExpo(
  env: PushEnv,
  sends: { device: PushDeviceRow; message: PushMessage }[],
  deadDeviceIds: Set<string>,
  tickets: { id: string; deviceId: string }[]
): Promise<number> {
  let accepted = 0;
  for (let start = 0; start < sends.length; start += EXPO_SEND_CHUNK) {
    const chunk = sends.slice(start, start + EXPO_SEND_CHUNK);
    let response: Response;
    try {
      response = await fetch(EXPO_PUSH_SEND_URL, {
        method: "POST",
        headers: expoHeaders(env),
        body: JSON.stringify(chunk.map(({ device, message }) => expoMessage(device, message))),
      });
    } catch (error) {
      logError("expo_push_request_failed", error);
      continue;
    }
    const payload = (await response.json().catch(() => null)) as {
      data?: ExpoTicket[];
      errors?: { code?: string }[];
    } | null;
    // Expo reports request-level failures (e.g. UNAUTHORIZED when the project
    // requires an access token) in `errors`, sometimes with a 200 status.
    if (!response.ok || payload?.errors?.length) {
      console.error(
        JSON.stringify({
          event: "expo_push_rejected",
          status: response.status,
          errors: payload?.errors?.map((error) => error.code ?? "unknown") ?? [],
        })
      );
      continue;
    }
    const results = payload?.data ?? [];
    results.forEach((ticket, index) => {
      const device = chunk[index]?.device;
      if (!device) return;
      if (ticket.status === "ok") {
        accepted += 1;
        tickets.push({ id: ticket.id, deviceId: device.id });
      } else if (ticket.details?.error === "DeviceNotRegistered") {
        deadDeviceIds.add(device.id);
      } else {
        console.error(
          JSON.stringify({ event: "expo_push_ticket_error", error: ticket.details?.error ?? "unknown" })
        );
      }
    });
  }
  return accepted;
}

function expoHeaders(env: PushEnv): HeadersInit {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "siso-backend",
    ...(env.EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
  };
}

async function sendWeb(
  env: PushEnv,
  sends: { device: PushDeviceRow; message: PushMessage }[],
  deadDeviceIds: Set<string>
): Promise<number> {
  if (sends.length === 0) {
    return 0;
  }
  if (!env.VAPID_PRIVATE_KEY) {
    console.warn(JSON.stringify({ event: "web_push_skipped", reason: "VAPID_PRIVATE_KEY not set" }));
    return 0;
  }

  const outcomes = await Promise.all(
    sends.map(async ({ device, message }) => {
      if (!device.p256dh || !device.auth) {
        deadDeviceIds.add(device.id);
        return false;
      }
      try {
        const request = await buildWebPushRequest(
          { endpoint: device.token, p256dh: device.p256dh, auth: device.auth },
          // Read by public/sw.js in the web client.
          {
            title: message.title,
            body: message.body,
            url: message.url,
            tag: message.tag,
            notificationId: message.notificationId,
            badge: message.badge,
          },
          {
            vapidPrivateJwk: env.VAPID_PRIVATE_KEY,
            subject: env.VAPID_SUBJECT,
            ttlSeconds: WEB_PUSH_TTL_SECONDS,
            urgency: "normal",
          }
        );
        const response = await fetch(request);
        // 404/410: the subscription expired or the user revoked permission.
        if (response.status === 404 || response.status === 410) {
          deadDeviceIds.add(device.id);
          return false;
        }
        if (!response.ok) {
          console.error(JSON.stringify({ event: "web_push_rejected", status: response.status }));
          return false;
        }
        return true;
      } catch (error) {
        logError("web_push_failed", error);
        return false;
      }
    })
  );
  return outcomes.filter(Boolean).length;
}

// ---------------------------------------------------------------------------
// Receipts (scheduled)
// ---------------------------------------------------------------------------

export type ReceiptRunResult = { checked: number; removed: number };

/**
 * Asks Expo for the receipts of tickets older than 15 minutes and deletes devices whose receipt
 * says DeviceNotRegistered. Checked tickets (and any older than Expo keeps receipts) are deleted.
 */
export async function checkPushReceipts(env: PushEnv, now: Date): Promise<ReceiptRunResult> {
  const result: ReceiptRunResult = { checked: 0, removed: 0 };
  const readyBefore = new Date(now.getTime() - RECEIPT_DELAY_MS).toISOString();
  const { results: rows } = await env.DB.prepare(
    `SELECT id, device_id FROM push_tickets WHERE created_at <= ?1 ORDER BY created_at LIMIT ?2`
  )
    .bind(readyBefore, EXPO_RECEIPTS_CHUNK)
    .all<{ id: string; device_id: string }>();

  if (rows.length > 0) {
    try {
      const response = await fetch(EXPO_PUSH_RECEIPTS_URL, {
        method: "POST",
        headers: expoHeaders(env),
        body: JSON.stringify({ ids: rows.map((row) => row.id) }),
      });
      const payload = (await response.json().catch(() => null)) as {
        data?: Record<string, ExpoReceipt>;
        errors?: { code?: string }[];
      } | null;
      if (!response.ok || payload?.errors?.length) {
        console.error(
          JSON.stringify({
            event: "expo_receipts_rejected",
            status: response.status,
            errors: payload?.errors?.map((error) => error.code ?? "unknown") ?? [],
          })
        );
        return result; // Keep the tickets and try again next time.
      }
      const receipts = payload?.data ?? {};

      const dead = new Set<string>();
      for (const row of rows) {
        const receipt = receipts[row.id];
        if (receipt?.status === "error") {
          if (receipt.details?.error === "DeviceNotRegistered") {
            dead.add(row.device_id);
          } else {
            console.error(
              JSON.stringify({ event: "expo_push_receipt_error", error: receipt.details?.error ?? "unknown" })
            );
          }
        }
      }

      await env.DB.batch([
        ...[...dead].map((id) => env.DB.prepare("DELETE FROM push_devices WHERE id = ?1").bind(id)),
        env.DB.prepare("DELETE FROM push_tickets WHERE id IN (SELECT value FROM json_each(?1))").bind(
          JSON.stringify(rows.map((row) => row.id))
        ),
      ]);
      result.checked = rows.length;
      result.removed = dead.size;
    } catch (error) {
      logError("expo_receipts_failed", error);
      return result;
    }
  }

  // Receipts older than a day are gone from Expo; drop tickets we never got to.
  await env.DB.prepare("DELETE FROM push_tickets WHERE created_at < ?1")
    .bind(new Date(now.getTime() - TICKET_MAX_AGE_MS).toISOString())
    .run();
  return result;
}

function logError(event: string, error: unknown): void {
  console.error(
    JSON.stringify({ event, message: error instanceof Error ? error.message : "unknown_error" })
  );
}
