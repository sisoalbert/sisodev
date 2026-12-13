# Over-the-air (OTA) updates

JavaScript and asset changes can reach installed iOS/Android apps without a store release, using `expo-updates` and EAS Update.

## Configuration

- `siso-client/app.json`: `runtimeVersion: { "policy": "appVersion" }` and `updates.url` (the EAS project's update endpoint).
- `siso-client/eas.json`: every build profile has a `channel` (`development`, `preview`, `production`). A build only receives updates published to the branch mapped to its channel.
- **Runtime version = app version.** An update is only delivered to builds with the same `version` in `app.json` (currently `1.0.0`). Change anything native (a new native module, SDK upgrade, permissions) and you need a **new build** plus a version bump; JS-only changes can ship as an update.
- Only builds made after `expo-updates` was added can receive updates.

## Publishing an update

Run from `siso-client/`:

```bash
npx eas-cli@latest update --branch production --environment production --message "What changed" --non-interactive
```

`--environment` is required in non-interactive mode. The update is available to the `production` channel (iOS and Android) for runtime `1.0.0`.

New native build when needed:

```bash
npx eas-cli@latest build --platform ios --profile production
```

## In the app

Release builds check for updates on launch and download them in the background; the new version applies on the **next** launch. Users can also do it by hand from the **Avatar** tab:

- **App updates** section: shows the app version and update status, with one button that adapts: *Check for updates* → *Download and restart* (or *Restart to apply* if it is already downloaded).
- **Update details** link → `/profile/update-details`: status, app version, runtime version, channel, source (built-in vs over-the-air), running update ID and publish date, last check time, and any available update, plus the same check/install buttons.

Code: `src/hooks/use-app-updates.ts` wraps `expo-updates` (`useUpdates`, `checkForUpdateAsync`, `fetchUpdateAsync`, `reloadAsync`) into one status (`unsupported`, `idle`, `checking`, `available`, `downloading`, `ready`, `upToDate`, `error`). On web and in development builds `Updates.isEnabled` is false (or the platform is web), so the status is `unsupported` and the screens explain why instead of offering buttons.
