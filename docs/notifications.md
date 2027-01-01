# Notifications

Every account has a **notifications list** (Profile → Notifications) stored in D1, and every
signed-in device can receive the same notifications as **push notifications**:

- **iOS and Android**: Expo push tokens, sent through Expo's push service (which forwards to
  APNs and FCM). Needs a development or store build; Expo Go cannot receive remote push.
- **Web**: the standard Web Push API. A service worker (`siso-client/public/sw.js`) shows the
  notifications, and the Worker encrypts and sends to the browser's push service itself.

What sends a notification today:

| Source | When | Title / body | Opens |
| --- | --- | --- | --- |
| Chat message (`ChatRoom` DO) | the recipient has no socket open in that chat | `@sender` / message preview | `/chat/<id>` |
| Reminder (`runDueReminders`) | the reminder fires, unless its type is email or its alarm rings on a phone (`docs/automations.md`) | reminder title / notes | `/automations` |
| Test (`POST /notifications/test`) | the user taps *Send a test notification* | "Test notification" | the list |

## Data (migration `0013_notifications.sql`)

- **`notifications`**: one row per entry in the list: `type` (`chat`, `reminder`, `system`),
  `title`, `body`, `url` (in-app path opened on tap), `count`, `created_at`, `read_at`.
  `group_key` collapses repeats: every message in a conversation updates the single row
  `chat:<conversationId>` (moving it to the top, marking it unread and bumping `count`) instead of
  adding a row per message. One-off notifications use their own id as the key. Rows older than
  90 days are pruned by the hourly scheduled run. Reading a whole chat marks its row read.
- **`push_devices`**: one row per device: `kind` `expo` (token) or `web` (endpoint plus the
  `p256dh`/`auth` keys), `platform`, and the **`session_id`** that registered it. Deleting the
  session (sign out, sign out everywhere, password reset, account deletion) deletes the device,
  and devices of expired sessions are skipped when sending. A token is unique: registering it
  again moves it to whoever is signed in now. At most 20 devices per user (oldest dropped).
- **`push_tickets`**: Expo push tickets waiting for their receipt (see below).

## Backend (`siso-backend`)

- `lib/notifications.ts`: `notifyUsers` / `notifyUser` upsert the list rows (one D1 batch),
  read the unread counts, then call `sendPush`. Push failures are logged, never thrown.
  Also: device validation (`validatePushDeviceInput`), the chat group key, pruning.
- `lib/push.ts`: `sendPush` loads the users' devices in one query and sends:
  - **Expo**: `POST https://exp.host/--/api/v2/push/send`, up to 100 messages per request, with
    `badge` (unread count), `channelId` (`chat` or `default`), `threadId` (the group key) and
    `data: { notificationId, url }`. `DeviceNotRegistered` tickets delete the device; other
    tickets are stored in `push_tickets`. Sends `Authorization: Bearer $EXPO_ACCESS_TOKEN` when
    that secret is set.
  - **Web**: one encrypted POST per subscription. 404/410 delete the device.
  - `checkPushReceipts` runs every 15 minutes from the `scheduled` handler: it asks
    `/push/getReceipts` about tickets older than 15 minutes, deletes devices whose receipt says
    `DeviceNotRegistered`, and drops tickets older than a day (Expo keeps receipts for 24 h).
- `lib/web-push.ts`: Web Push with Web Crypto only (the `web-push` npm package needs Node's
  `crypto`/`https`, which workerd lacks): RFC 8291 `aes128gcm` payload encryption and an RFC 8292
  VAPID ES256 JWT. The test suite decrypts the payload exactly as a browser does, and the
  encryption was cross-checked against the reference `http_ece` library.
- Web Push endpoints must be on a known browser push service (`fcm.googleapis.com`,
  `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`) so the Worker never POSTs
  to arbitrary URLs.

### API (`/api/v1/notifications`, all authenticated)

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `GET` | `/` | `?cursor=&limit=` (≤ 100, default 30) | `{ notifications, unreadCount, nextCursor }`, newest first |
| `GET` | `/unread-count` | | `{ unreadCount }` |
| `POST` | `/:id/read` | | `{ notification, unreadCount }` |
| `POST` | `/read-all` | | `{ unreadCount: 0 }` |
| `DELETE` | `/:id` | | `204` |
| `DELETE` | `/` | | `204` (clears the list) |
| `POST` | `/test` | | `201 { notification, delivered }` (10 per hour) |
| `GET` | `/web-push-key` | | `{ publicKey }`, or `null` when web push is not configured |
| `POST` | `/devices` | `{ kind: "expo", token, platform: "ios" \| "android" }` or `{ kind: "web", subscription }` | `201 { device }` (30 per hour) |
| `DELETE` | `/devices` | `{ token }` (Expo token or web endpoint) | `204` |

The cursor is `<createdAt>|<id>`; pass the previous page's `nextCursor` back unchanged.

### Configuration

- `VAPID_PUBLIC_KEY` (text, in `cloudflare.config.ts`) and `VAPID_PRIVATE_KEY` (secret, the
  private JWK as JSON) are one key pair. Generate a new pair with `bunx @pushforge/builder vapid`
  (used only as a key generator). Changing the pair makes every browser subscription invalid;
  the client notices the different key and subscribes again the next time it starts.
- `VAPID_SUBJECT` (text): the contact push services see, `https://www.sisodev.com`.
- `EXPO_ACCESS_TOKEN` (secret, deliberately not declared in the config so local dev and tests
  never require it): **required in production**, because "Enhanced push security" is on for the
  `@questerstudios/siso` project. Without it Expo answers every send with `UNAUTHORIZED`, so
  iOS/Android get nothing while the in-app list still fills; the Worker logs this as
  `expo_push_rejected` with `errors: ["UNAUTHORIZED"]`. Create a robot access token at
  expo.dev (account settings → Access tokens) and set it with
  `cf workers secrets update EXPO_ACCESS_TOKEN --type secret_text`.

## Client (`siso-client`)

- `lib/push-notifications.ts` (native) / `.web.ts` (browser), same API
  (`push-notifications.types.ts`): `getPushStatus`, `enablePushNotifications` (asks for
  permission and registers), `syncPushRegistration` (registers silently when already allowed),
  `subscribeToNotificationOpens`, `subscribeToNotificationsReceived`, `setAppBadgeCount`.
  - Native: `expo-notifications`. Foreground notifications show as banners; Android channels
    `default` ("General") and `chat` ("Messages") are created before asking for permission;
    the Expo token uses the EAS `projectId` from `app.json`. Both channels vibrate since 1.4.0,
    but Android fixes that when a channel is first created: installs updated from an older
    version keep the old setting until the app is reinstalled.
    **Never call `getDevicePushTokenAsync` (or `getExpoPushTokenAsync` without `devicePushToken`)
    from a push-token listener**: fetching the device token fires the listener again. The hook's
    listener passes the event's token on and is not forced; registrations also share one
    in-flight call and wait 60 s after a failure (only the *Turn on notifications* button skips
    the wait). A forced listener caused an endless `POST /devices` loop on 17 Dec 2026: 48,958
    rejected requests, about 98,000 D1 rows written, 98% of the free-plan daily limit.
  - Web: registers `/sw.js`, subscribes with the server's VAPID key (resubscribing if the key
    changed), and listens to the worker's `siso:open` / `siso:push` messages. The permission
    prompt only appears from a click, so it is behind the *Turn on notifications* row.
- `hooks/use-push-notifications.ts` (mounted in the root layout while signed in): registers the
  device on start, opens `url` from a tapped notification and marks it read (including the one
  that launched the app), refreshes the unread count when a notification arrives or the app comes
  back to the foreground, and mirrors it on the app icon badge.
- `store/notifications-store.ts` (Zustand, reset on sign-out) and `lib/notifications-api.ts`.
- `app/profile/notifications.tsx` (`/profile/notifications`): device status (turn on / blocked /
  not available, with what to do), *Send a test notification*, then the list with unread dots,
  *Mark all read*, delete per entry, *Load more* and *Clear all*. The Profile tab's
  **Notifications** row shows the unread count.
- Only in-app paths (`/…`) are ever opened from a notification (`isInternalPath`), in the app and
  in the service worker.

### Web specifics

- `public/sw.js` has no `fetch` handler, so it never caches or intercepts the app.
- **iPhone and iPad** only offer Web Push to sites added to the Home Screen (iOS 16.4+). The page
  explains this when `PushManager` is missing. `public/manifest.webmanifest` and the
  `apple-touch-icon` (linked by `scripts/patch-web-html.mjs` after `expo export`) make the site
  installable.
- `public/icons/`: app icons for the manifest and the monochrome `badge-96.png` that Android
  Chrome shows in the status bar.

## Setup and release checklist

1. **Credentials** (once):
   - Android: Firebase console → Project settings → Service accounts → *Generate new private key*,
     then `bunx eas-cli credentials` → Android → production → Google Service Account → *Manage
     your Google Service Account Key for Push Notifications (FCM V1)* → upload it. Keep that JSON
     out of git. `google-services.json` is already configured.
   - iOS: `bunx eas-cli credentials` → iOS → *Push Notifications: Manage your Apple Push
     Notifications Key* (or answer yes to the push prompt during `eas build`). Needs the paid
     Apple Developer account.
   - Web: `cf workers secrets update VAPID_PRIVATE_KEY --type secret_text` with the private JWK
     (local development reads it from `siso-backend/.dev.vars`).
2. **Backend**: `bun --cwd siso-backend db:migrate:remote`, then `bun backend:deploy`.
3. **Web client**: deploy to Vercel after the backend.
4. **Apps**: `expo-notifications` is a native module, so this needs new builds (`version`
   `1.2.0`, a new runtime). `eas build --profile production` for both platforms; builds on
   1.1.0 keep working but never receive push and do not get OTA updates made for 1.2.0.

## Testing

- `test/notifications.test.ts` covers the API, paging, privacy, device validation and
  ownership, sign-out cleanup, Expo tickets and receipts, real Web Push encryption and VAPID
  (decrypted and verified in the test), chat pushes (collapsed per conversation, cleared on
  read) and reminder pushes. The Expo API and the browser push service are mocked.
- On a device: open Profile → Notifications → *Turn on notifications* → *Send a test
  notification*. Push needs a physical phone (simulators and emulators show "Not available
  here").
