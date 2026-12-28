# Copying and sharing

Both `expo-clipboard` and `expo-sharing` are native modules, so they ship in the 1.4.0 binary, never by an OTA update to older builds. Neither needs a config plugin here: the `expo-sharing` plugin is only for *receiving* shares from other apps, which Siso does not do.

- **Copy** (`lib/clipboard.ts`): `copyTextToClipboard` with `expo-clipboard`. `clipboard.web.ts` uses the browser clipboard with a fallback for older browsers.
- **Share** (`lib/share.ts`): `expo-sharing` only shares local files.
  - `shareNote`: note menu → **Share as text**. The typed text as a `.txt` named after the note. Drawings and photos are not included.
  - `sharePhoto`: tap a photo in a note → **Share**. The stored photo has no extension, so it is copied to a named file first.
  - `shareText`: long-press a chat message → **Share**. Plain text, so it uses React Native's `Share`.
  - Files are written to `shared/` in the cache folder, emptied before each share.
- **Web** (`lib/share.web.ts`): the Web Share API, or a download where the browser cannot share files. Chat messages have no Share action in browsers without it.
