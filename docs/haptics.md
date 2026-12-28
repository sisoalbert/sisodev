# Haptics

Vibration feedback on iOS and Android with `expo-haptics`. Web does nothing. The module is native, so it ships in the 1.4.0 binary, never by an OTA update to older builds.

## How it works

- `siso-client/src/lib/haptics.ts` is the only file that calls `expo-haptics`. Failures are swallowed.
  - `haptic(kind)`: `tap` (buttons, rows), `select` (tabs, tools, colours, toggles), `press` (send, create, submit, long-press), `success`, `warning` (destructive buttons), `error`.
  - `hapticIncoming()`: a message or notification that arrives while the app is open. The same message can come over the chat socket, the inbox socket and push, so it vibrates at most once every 1.5 seconds.
  - iOS uses the Taptic Engine. Android uses the system haptics engine (`performAndroidHapticsAsync`), which follows the phone's touch feedback setting; incoming messages use the vibrator.
- `siso-client/src/components/pressable.tsx` wraps React Native's `Pressable`. **Import it instead of the original.** It plays `select` for `radio`, `tab`, `checkbox` and `switch` roles and `tap` otherwise; pass `haptic="press"` to change it or `haptic={false}` for backdrops.

## Where

- Bottom tabs: `listeners.tabPress` on each `NativeTabs.Trigger` (`components/app-tabs.tsx`).
- Chat: sending, retrying, failures, incoming messages, copy and delete. The chat library adds its own for its message menu once `expo-haptics` is installed.
- Notes: every toolbar tool, colour, format and Insert action, plus creating, deleting, summarising and photos.
- Results of forms: sign-in, sign-up, codes, profile, reminders, agents. Pull to refresh.
- In the background the system notification vibrates (`docs/notifications.md`).

iOS plays nothing in Low Power Mode, while the camera or dictation is active, or when haptics are off in Settings.
