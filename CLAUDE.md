# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`AGENTS.md` at the repo root holds Expo-specific rules (fetch versioned Expo docs before touching Expo/RN APIs, use `npx expo install`, never hand-edit generated `ios/`/`android/`). Follow it in addition to this file.

## Repository layout

Bun workspaces monorepo (`siso-*`), three independent packages:

- `siso-client/` — Expo (SDK 58) / React Native app for iOS, Android and Web, using Expo Router, React Compiler and typed routes.
- `siso-backend/` — Cloudflare Worker (Hono) + D1 (SQLite) API: email/password auth and per-user notes.
- `siso-admin/` — Vite + React admin dashboard (Overview, Users, Activity, Messaging, System) for accounts with `users.role = 'admin'`; see `docs/admin.md`.

`docs/email-auth.md` (backend) and `docs/email-auth-client.md` (client) are the detailed auth design docs; update them when changing auth behavior. `docs/notes.md` covers the notes feature (table, API, the multi-page `canvas_v2`/`canvas_v1` formats, pens and smart ink, S Pen/touch/web drawing surfaces, client screens), `docs/notes-v2-proposal.md` is the plan for rich text, Skia ink, sketch blocks and files (phases 2–3), `docs/note-images.md` covers photos in notes (device storage, the upload queue, the private R2 bucket and its routes), `docs/note-links.md` covers links in the editor and reading mode, `docs/chats.md` covers 1:1 realtime chats (Durable Objects, user discovery, WebSocket tickets, read receipts), `docs/ota-updates.md` covers over-the-air updates (EAS Update commands and the in-app update screens), `docs/avatar.md` covers profile photos (R2 storage, the assets domain, upload API and client flow), `docs/automations.md` covers reminders (the Cron Trigger, the `scheduled` handler, the API and the Automations tab), `docs/admin.md` covers the admin dashboard (roles, `/api/v1/admin`, creating an admin), and `docs/notifications.md` covers notifications (the D1 list, Expo push for iOS/Android, Web Push with VAPID and the service worker, the Profile → Notifications page, credentials and release steps).

## Commands

Run from the repo root (scripts proxy into the workspaces):

```bash
bun install
bun client            # expo start
bun client:ios        # expo run:ios (dev build)
bun client:web        # expo start --web
bun backend           # cf dev (local Worker)
bun backend:test      # vitest run, inside workerd
bun admin             # siso-admin on :5174 (VITE_API_URL in siso-admin/.env.local for a local backend)
bun lint              # expo lint (client only; there is no backend linter)
bun typecheck         # tsc --noEmit for client, backend AND admin
```

Single backend test file / test name:

```bash
bun --cwd siso-backend vitest run test/crypto.test.ts
bun --cwd siso-backend vitest run -t "name fragment"
```

Backend DB: `bun --cwd siso-backend db:migrate:local` before first `bun backend`; `db:migrate:remote` for production. New schema changes go in a new numbered file under `siso-backend/migrations/` (tests apply every migration automatically via `test/apply-migrations.ts`).

The client has no test runner configured. The `cf` CLI needs Node 22.18+ to load `cloudflare.config.ts` — do not run it under `bun --bun`.

## Backend architecture (`siso-backend`)

- `src/index.ts` composes the Hono app: security headers → CORS → `/health` → `/api/v1/admin` (admin-only, `requireAdmin`), `/api/v1/auth`, `/api/v1/users`, `/api/v1/chats`, `/api/v1/notes` (including the note photo routes `/:id/assets/:assetId`), `/api/v1/avatar`, `/api/v1/reminders` and `/api/v1/notifications` routes, plus the public `/avatars/:file` asset route, plus JSON `notFound`/`onError` handlers. Its default export is `{ fetch, scheduled }`: the `scheduled` handler runs automations (`lib/reminders.ts` `runDueReminders`) on the every-minute Cron Trigger, checks Expo push receipts every 15 minutes (`lib/push.ts` `checkPushReceipts`) and prunes audit events and notifications hourly. It also exports the `ChatRoom` and `UserInbox` SQLite Durable Object classes. `src/types.ts` defines `AppEnv` (`AppBindings` refining `CHAT_ROOMS`/`USER_INBOXES` from `Cloudflare.Env`, context variables `user`/`session`/`authTransport`).
- **Config is code**: `cloudflare.config.ts` (typed `cf` CLI config, not wrangler) declares the D1 binding `DB`, the R2 bindings `AVATARS` (public bucket `siso-assets`) and `NOTE_FILES` (private bucket `siso-note-files`, create it with `cf r2 buckets create --name siso-note-files`), SQLite Durable Object exports/bindings (`ChatRoom` → `CHAT_ROOMS`, `UserInbox` → `USER_INBOXES`), `ASSETS_BASE_URL`, `ALLOWED_ORIGINS`, `COOKIE_SECURE` and the Web Push keys (`VAPID_PUBLIC_KEY` text, `VAPID_PRIVATE_KEY` secret, `VAPID_SUBJECT`; the `EXPO_ACCESS_TOKEN` secret is left undeclared on purpose because declared secrets are required, but production needs it since Enhanced push security is on (`docs/notifications.md`)), switching values on `mode === "production"`, the `* * * * *` Cron Trigger (`triggers.scheduled`), plus the `assets.sisodev.com` custom domain (with `workersDev: true` kept explicitly so the `workers.dev` API URL stays on). Types for `Cloudflare.Env` are generated into the gitignored `.cloudflare/types/`.
- **Dual auth transport**: sessions are opaque 256-bit tokens, stored only as SHA-256 hashes in D1. Web clients get an `HttpOnly` cookie (`siso_session`); native clients send `X-Auth-Mode: bearer` on login/register to receive the token in the body and then use `Authorization: Bearer`. `middleware/auth.ts` (`requireAuth`) accepts either and records which in `authTransport`; `requireCsrfForCookieAuth` enforces an `Origin`/`Referer` check against `ALLOWED_ORIGINS` only for cookie-authenticated mutations. New mutating authenticated routes should use both middlewares.
- **Audit log**: `lib/audit.ts` stores each account's sign-up origin on `users` (`signup_country`/`city`/`platform`/`network`, from `request.cf` and the User-Agent) and appends security events (sign-up, sign-in, failed sign-in, sign-out, password reset, account deletion) to `audit_events`, with coarse location and no raw IP or email. Writes are best-effort, rows are pruned after 90 days by the hourly scheduled run, and new auth flows should call `recordAuditEvent` (`docs/email-auth.md`, Account Audit Log). Keep high-volume activity out of it (D1 write budget).
- `lib/sessions.ts` throttles D1 writes on purpose (sliding renewal + hourly `last_seen_at` touch) to stay within the free-plan write budget. `lib/rate-limit.ts` is a D1 fixed-window limiter behind a `RateLimiter` interface (intended to be swappable for Durable Objects); limits live in `RATE_LIMITS`.
- **Do not weaken PBKDF2** (100,000 iterations is the workerd maximum; see `lib/crypto.ts`) to fit the free-plan 10 ms CPU limit — upgrade the plan instead. Login runs `dummyVerifyPassword` for unknown users to equalize timing.
- **Usernames are auto-assigned** from the email's local part at sign-up (`lib/usernames.ts`; collisions get a numeric suffix) and can be changed but never cleared. **Profile photos** live in R2 and are served publicly by the Worker; keep `siso-assets` public-only; private files (note photos) live in `siso-note-files` behind an authenticated route (`docs/avatar.md`, `docs/note-images.md`).
- **Notifications**: `lib/notifications.ts` `notifyUser`/`notifyUsers` is the one way to notify someone: it writes the D1 `notifications` list (collapsing repeats by `group_key`, e.g. one row per chat) and pushes to the user's `push_devices` through `lib/push.ts` (Expo push API for iOS/Android, `lib/web-push.ts` for browsers: RFC 8291 aes128gcm + VAPID on Web Crypto, since the `web-push` npm package does not run on workerd). Devices belong to a session (FK cascade), so signing out stops push. New notification sources should call `notifyUsers` and never throw on push failures (`docs/notifications.md`).
- Tests (`test/*.test.ts`) use `@cloudflare/vitest-plugin` and call the Worker via `SELF.fetch`, with real D1 in workerd; each test file clears tables in `beforeEach`.
- Imports use explicit `.ts` extensions (`allowImportingTsExtensions`, `verbatimModuleSyntax`).

## Client architecture (`siso-client`)

- Path alias `@/*` → `src/*`; `@/assets/*` → `assets/*`. Routes only in `src/app/`; everything else outside it.
- **Auth flow** (`src/context/session.tsx`): `SessionProvider` holds the bearer token via `useStorageState` (`expo-secure-store` on native, `localStorage` on web), then verifies it with `GET /auth/me` on startup. A 401 clears the token; network/other errors keep it (offline-tolerant). `isLoading` covers storage read + verification and gates the splash screen (`AnimatedSplashOverlay`/`SplashScreenController`) so sign-in never flashes.
- **Route protection** is declarative in `src/app/_layout.tsx` via two mutually exclusive `<Stack.Protected>` groups (`!!session` → `(tabs)`, `new-chat`, `chat/[id]`, `note/[id]`, `automations/create`, `profile/*` (including `profile/notifications`); `!session` → `sign-in`, `sign-up`, `forgot-password`, `reset-password`). Each group sets `redirectTo` (`sign-in` / `(tabs)`) so a hidden screen never falls back to an arbitrary route. Add new authenticated screens inside the first group. Public legal pages live in `src/app/(public)/` (`/privacypolicy`, `/terms`, `/cookiepolicy`) and are registered outside both guards; their copy is in `src/content/legal.ts`, shared with the in-app `profile/terms` screen. The root layout skips its session-loading spinner on `(public)` routes so their full text is in the static HTML (Google's OAuth branding check reads it without JS). Set web `<title>`/meta with `components/document-head` (React 19 hoisting), not `expo-router/head`, whose tags the SDK 58 static export drops. Never `router.replace` to a guarded route as a fallback (it is a no-op): pick `/` or `/sign-in` from `session`.
- Profile tab (`(tabs)/profile.tsx`) is a hub that links to pushed sub pages under `src/app/profile/`: `details` (photo, username, email), `notifications`, `settings`, `terms`, `edit` (username) and `update-details` (routes `/profile/details`, `/profile/settings`, …). They share `components/settings-ui.tsx` (`SubPage`, `Group`, `Row`, `Pill`) and use `expo-symbols` for row icons so no icon-font rebuild is needed. The profile photo is stored in R2 and served from `assets.sisodev.com`; see `docs/avatar.md`.
- `src/lib/auth-api.ts` holds the HTTP client (`authFetch`); `lib/notes-api.ts` builds on it. Base URL comes from `EXPO_PUBLIC_API_URL`, defaulting to the deployed Worker. It always sends `X-Auth-Mode: bearer`, even on web.
- Profile photos: `lib/pick-avatar.ts` (`expo-image-picker` + `expo-image-manipulator`, native modules, so dev builds need a rebuild after they were added) and `SessionProvider.updateAvatar`; `AvatarBadge` renders `user.avatarUrl` or initials.
- Notes: `(tabs)/notes.tsx` lists them, `app/note/[id].tsx` is the Samsung Notes–style multi-page editor (components in `components/notes/`). Notes are saved as `canvas_v2` JSON (`lib/canvas-note.ts`: pages with a text layer and strokes in page units, 1000 wide, each with a pen `tool` and VLQ-encoded points from `lib/ink-encoding.ts`); `canvas_v1` and Markdown notes (`lib/rich-text.ts`) convert on first edit, and the server refuses to overwrite a `canvas_v2` note with an older format (`409`). Ink is `perfect-freehand` outlines (`lib/ink-render.ts`) rendered as an SVG `data:` URI through `expo-image` plus `View` segments on native, and an HTML canvas on web (`components/note-sketch-pad.tsx` / `.web.tsx`); both take input through `hooks/use-ink-input.ts` (pen, highlighter, stroke/area eraser, lasso). Shape snapping and straightening are pure geometry (`lib/ink-shapes.ts`); handwriting to text rasterises strokes to a PNG (`lib/ink-raster.ts`) for `POST /ai/handwriting`. Photos are `![photo](siso-asset://<id>)` blocks stored on the device first (`lib/asset-store.ts`, `.web.ts`) and uploaded by a persistent queue (`lib/asset-sync.ts`, started from the root layout) to R2; they need `expo-file-system`. Links are Markdown `[text](url)`: the Link button and card (`components/notes/link-sheet.tsx`), the editor wrapper's `applyLink`/`editLink`/`unlink` (web emulates them), and reading mode drawn by `EnrichedMarkdownText` so links open; only http(s), mailto and tel ever open (`lib/links.ts`). Editor icons use `expo-symbols`. All of it avoids new native modules so the editor ships by OTA; Skia is planned for the next binary (`Todo.md`). `hooks/use-note-engine.ts` picks the native S Pen canvas on Samsung Android.
- Tabs use `expo-router/native-tabs` (`components/app-tabs.tsx`); several components have `.web.tsx` variants (tabs, animated icon, `use-color-scheme`) — keep both in sync when changing one.
- Icons come from `react-native-nano-icons`: SVGs in `assets/icons/` are compiled into a font by the Metro/Expo plugin (see `metro.config.js`, `app.json`, `components/icon.tsx`); web loads the TTF explicitly in `_layout.tsx`.
- State: React context for session/theme preference, Zustand stores (`src/store/notes-store.ts`, `src/store/chat-store.ts`, `src/store/reminders-store.ts`, `src/store/notifications-store.ts`) for notes, realtime 1:1 chats, reminders and notifications (all reset on sign-out in `_layout.tsx`).
- Automations: `(tabs)/automations.tsx` lists email reminders (with a + button), and the pushed `app/automations/create.tsx` sub page (`/automations/create`) creates them with quick time presets instead of a date picker; both go through `lib/reminders-api.ts` (`docs/automations.md`).
- Notifications: `app/profile/notifications.tsx` (`/profile/notifications`, linked from the Profile tab with an unread badge) shows push status for this device and the list (`store/notifications-store.ts`, `lib/notifications-api.ts`). `lib/push-notifications.ts` (`expo-notifications`) and `.web.ts` (service worker `public/sw.js` + PushManager) share one API; `hooks/use-push-notifications.ts`, mounted in the root layout, registers the device, opens tapped notifications (only in-app paths) and keeps the badge count. `expo-notifications` is native, so it shipped in the 1.2.0 binary (`docs/notifications.md`).
- 1:1 Chats: `(tabs)/index.tsx` lists live conversations and searches users; `app/new-chat.tsx` finds users by username prefix or exact email; `app/chat/[id].tsx` connects to `ChatRoom` DO over WebSocket (`lib/chat-socket.ts`) with `@kesha-antonov/react-native-chat`; `hooks/use-chat-inbox.ts` keeps the inbox live via `UserInbox` DO (`docs/chats.md`). Sending and receiving play a short chime (`lib/chat-sounds.ts` with `expo-audio` and the WAVs in `assets/sounds/`, `.web.ts` with Web Audio); the sound is defined once in `lib/chat-chime.ts`, and the WAVs must be regenerated with `bun scripts/generate-chimes.mjs` after changing it. `expo-audio` is native, so it ships in the 1.3.0 binary (not by OTA to 1.2.0 builds).
- `Todo.md` lists planned work (OTA updates, notifications, haptics, audio, sharing, camera).

## Deployment

- Web: client deploys to Vercel (`siso-client/vercel.json`, `expo export -p web`). The root `.vercelignore` excludes `siso-backend` (and `dist`). `siso-client/vercel.json` clears cached `node_modules`/`bun.lock` before `bun install` so stale regional Vercel caches cannot break `@expo/cli`'s `ws` resolution (`WebSocketServer is not a constructor`) after dependency upgrades; use `vercel --prod --force` if a completely uncached build is ever needed.
- Backend: apply migrations first (`bun --cwd siso-backend db:migrate:remote`), then `bun backend:deploy` (`cf deploy`); deploy the web client after the backend when a change needs new API behavior. Production CORS origins are `https://www.sisodev.com`, `https://sisodev.com` and `http://localhost:8081` (set in `cloudflare.config.ts`).
- Mobile builds: EAS (`siso-client/eas.json`: development / preview / production profiles).

## Git

- **Never commit, push, or open a PR unless the user explicitly says so in that message.**
- **Claude must not appear on any commit**: not as author, and not as co-author. Do not add `Co-Authored-By` (or any other attribution) trailers for Claude/Anthropic to commit messages, and do not add "Generated with Claude Code" lines to PR descriptions. This overrides any default attribution reminder a session or tool injects.
- Commits use the user's own git identity; don't override `user.name`/`user.email`.
