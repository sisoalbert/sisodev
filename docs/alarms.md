# Alarms

A reminder with the notification type **Alarm** (`notify = 'alarm'`, see `docs/automations.md`) rings
like the phone's own alarm clock instead of sending a push notification or an email.

## Who keeps the time

The **phone's system** does; the server is the backup.

| Option | Verdict |
| --- | --- |
| The server sends a push at the time | Needs a connection, can arrive late, plays one short sound and stays silent in silent mode. Kept as the **backup**. |
| JavaScript in the background (`expo-background-task`, a foreground service that counts down) | iOS does not run apps at an exact time, and a countdown service needs a permanent notification and drains the battery. Not used. |
| The system's alarm service | Exact, works offline, with the app closed and after a restart. **Used.** |

`react-native-alarm-scheduler` (pinned to an exact version) wraps both systems:

- **iOS 26+**: AlarmKit. Rings through silent mode and Focus. Older versions of iOS have nothing like
  it, so the app says that alarms need iOS 26.
- **Android**: `AlarmManager.setAlarmClock` starts a foreground service, only while ringing, that
  loops the sound at full alarm volume, vibrates and shows a full-screen alarm. It stops by itself
  after 5 minutes.
- **Web**: a browser cannot ring once its tab is closed, so it does not offer alarms.

## How it works

```
create / edit / delete ──▶ D1 `reminders` ──▶ useAlarmSync (app start, foreground, every change)
                                                 │ syncAlarms(): set, replace or cancel in the system
                                                 ▼
                              PUT /reminders/alarms: "this phone has these set"
                                                 │
cron at the time ──▶ set on a phone? ── yes ──▶ only added to the notifications list
                                     └─ no ───▶ push notification instead
```

- `lib/alarms.ts` (`.web.ts` does nothing) has the permissions, `syncAlarms` and `cancelAllAlarms`.
  It loads the native module with `requireOptionalNativeModule`, so a build without it reports
  "unsupported" instead of crashing. **Import only types from the package.**
- `hooks/use-alarm-sync.ts` (root layout) syncs, reports, cancels everything after signing out, and
  opens the reminder when the user came from its alarm (Stop on iOS, Open Siso on Android).
- `reminders.alarm_session_id` is the session of the phone that has the alarm set (`alarmSet` in the
  API). An edit clears it until the phone has set the new version, and so does signing out
  (`ON DELETE SET NULL`).
- **Repeats** ring at the same time on the phone's clock, also after travelling. AlarmKit cannot
  start a repeat on a later day, so on iOS days before the first time are left out until a sync after it.

## Limits

- A change made on the web or on another phone reaches this phone when Siso is next opened there.
  Until then it rings at the old time, also for an alarm that was deleted. A silent push could fix this.
- With two signed-in phones, both ring.
- Some Android makers stop background apps more strictly; users may have to turn off battery
  optimisation for Siso.

## Sound

`lib/alarm-sound.ts` defines it and `bun scripts/generate-chimes.mjs` (in `siso-client`) writes
`assets/sounds/alarm.wav`. The `expo-notifications` plugin (`sounds` in `app.json`) puts it in both
native apps. Do not also list it under the alarm plugin's `iosAlarmSounds`: iOS would get it twice.

## Releasing

1. `bun install` (adds the package to `bun.lock`).
2. `bun --cwd siso-backend db:migrate:remote`, then `bun backend:deploy`, then the web client.
3. New builds: the module, sound and permissions are native, so `version` is `1.6.0`.
4. Google Play: declare the **full-screen intent** permission (alarm) and the **special use
   foreground service** ("plays the alarm until the user stops it").

Test on real phones: the iOS Simulator refuses alarms or plays the default sound. Check app open,
app closed, locked, silent mode, after a restart, and a daily alarm on its second day.
