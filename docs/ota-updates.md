# Over-the-air (OTA) updates

JavaScript and asset changes can reach installed iOS/Android apps without a store release, using `expo-updates` and EAS Update.

## Configuration

- `siso-client/app.json`: `runtimeVersion: { "policy": "appVersion" }` and `updates.url` (the EAS project's update endpoint).
- `siso-client/eas.json`: every build profile has a `channel` (`development`, `preview`, `production`). A build only receives updates published to the branch mapped to its channel.
- **Runtime version = app version.** An update is only delivered to builds with the same `version` in `app.json` (currently `1.6.0`; 1.2.0 added `expo-notifications`, see `docs/notifications.md`, 1.3.0 added `expo-audio` for the chat chimes, see `docs/chats.md`, 1.4.0 added `expo-haptics`, `expo-clipboard` and `expo-sharing`, see `docs/haptics.md` and `docs/sharing.md`, 1.5.0 added the microphone permission for voice messages, see `docs/voice-messages.md`, and 1.6.0 added `react-native-alarm-scheduler` and the alarm sound, see `docs/alarms.md`). Change anything native (a new native module, SDK upgrade, permissions) and you need a **new build** plus a version bump; JS-only changes can ship as an update.
- Only builds made after `expo-updates` was added can receive updates.

## Publishing an update

Run from `siso-client/`:

```bash
npx eas-cli@latest update --branch production --environment production --message "What changed" --non-interactive
```

`--environment` is required in non-interactive mode. The update is available to the `production` channel (iOS and Android) for the runtime that matches the current `version`.

New native build when needed:

```bash
npx eas-cli@latest build --platform ios --profile production
```

## In the app

Release builds check for updates on launch and download them in the background; the new version applies on the **next** launch. Users can also check manually from the **Profile** tab or **Settings**:

- **App updates** row → `/profile/update-details`: shows the app version and update status.
- **App updates** screen (`/profile/update-details`): compact status card with version pill and a single adapting action (*Check for updates* → *Download & restart* / *Restart to apply*), plus a collapsible *Technical details* section on native release builds (runtime version, channel, source, update ID, publish date, last check time, and any available update). On web, it prompts users to refresh the page with a *Refresh page* button.

Code: `src/hooks/use-app-updates.ts` wraps `expo-updates` (`useUpdates`, `checkForUpdateAsync`, `fetchUpdateAsync`, `reloadAsync`) into one status (`web`, `unsupported`, `idle`, `checking`, `available`, `downloading`, `ready`, `upToDate`, `error`). On web, the status is `web`; in native development builds `Updates.isEnabled` is false, so the status is `unsupported`.
