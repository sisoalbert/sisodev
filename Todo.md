[ ] Add OTA updates (whole App, avatar screen for manual request)
[x] Add expo-notifications (whole App): push for chats and reminders, web push, the notifications list (`docs/notifications.md`)
[ ] Add expo-haptics (whole App)
[ ] Add expo-audio (CHAT SCREEN)
[ ] Add expo-sharing (CHAT SCREEN)
[ ] Add expo-camera (CHAT SCREEN/PROFILE PICTURE)
[ ] Add expo background and foreground (OTA UPDATES)
[ ] Ensure bottom tab comply to https://docs.expo.dev/router/advanced/native-tabs/
[ ] Next binary release (notes, Phase 2 of `docs/notes-v2-proposal.md`): add `react-native-skia` (with `expo-build-properties`, Android minSdk 26) and draw native ink with it instead of the expo-image SVG + View segments in `components/note-sketch-pad.tsx` (feed it the same `perfect-freehand` outlines from `lib/ink-render.ts`; take stylus pressure from gesture-handler's `stylusData`); add `react-native-enriched-markdown` once `insertImage` is in a stable release; compile the note editor icons into the nano-icons font (`assets/icons/`) instead of expo-symbols in `components/notes/note-icons.tsx`; bump the app version so the new runtime does not receive OTA updates meant for the old binary
