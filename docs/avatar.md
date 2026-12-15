# Profile photo (avatar)

Users can upload a profile photo from **Profile → Profile details**. Without one, the app shows initials.

## How it works

- **Storage**: the image is an object in the R2 bucket `siso-assets` (Worker binding `AVATARS`), under `avatars/<32 hex chars>.<jpg|png|webp>`. `users.avatar_key` (migration `0005_avatars.sql`) stores the key; `NULL` means no photo.
- **Public bucket only**: `siso-assets` is for files that anyone may view (avatars). Never put private files in it. Author-only files, such as future note images, belong in a separate private bucket with no public domain, served only through an authenticated route that checks ownership.
- **Serving**: the same Worker serves `GET /avatars/<file>` publicly on the custom domain **`assets.sisodev.com`** (declared in `cloudflare.config.ts` via `domains`). Keys are random and change on every upload, so responses are `Cache-Control: public, max-age=31536000, immutable`. Only well-formed keys are served.
- **User object**: `/auth/me`, login and register return `avatarUrl` (`ASSETS_BASE_URL` + key, or `null`). `ASSETS_BASE_URL` is `https://assets.sisodev.com` in production and `http://localhost:5173` in local dev.
- **API** (authenticated, cookie mutations also need the CSRF origin check):
  - `PUT /api/v1/avatar`: raw image body, max 256 KB. The format is detected from magic bytes (JPEG, PNG, WebP); the `Content-Type` header is ignored. Rate limited per user. Returns `{ user }`. The previous object is deleted.
  - `DELETE /api/v1/avatar`: removes the photo and its object. Returns `{ user }`.
- **Google sign-in seed**: On initial Google sign-up or first account link (only when `users.avatar_key IS NULL`), `POST /api/v1/auth/google` performs a best-effort import of Google's `picture` claim (`*.googleusercontent.com` HTTPS allowlist, upgraded to `=s256-c`, max 256 KB, magic-byte validated) into R2 `AVATARS` so it is served from `assets.sisodev.com` and never overwrites custom uploads or intentional removals.
- Deleting the account also deletes the stored photo.

## Client

`lib/pick-avatar.ts` asks for photo-library permission (`expo-image-picker`), lets the user crop to a square, then center-crops (web) and resizes to 512 px JPEG at 0.8 quality (`expo-image-manipulator`) so uploads are far below the limit. `SessionProvider.updateAvatar(blob | null)` uploads or removes the photo and refreshes the cached user. `AvatarBadge` renders `avatarUrl` with `expo-image`, falling back to initials.

`expo-image-picker` and `expo-image-manipulator` are native modules: development builds need a rebuild (`bun client:ios`) after pulling this change. `app.json` configures the picker with a photo-library message and no camera or microphone permission.

## Deploying

1. Apply the migration: `bun --cwd siso-backend db:migrate:remote`.
2. `bun backend:deploy`. This creates the `siso-assets` bucket binding and attaches `assets.sisodev.com` to the Worker (the `sisodev.com` zone must be on the same Cloudflare account).
3. Then deploy the web client.

`workersDev: true` is set explicitly because adding a custom domain otherwise turns the `workers.dev` URL off, and the apps call the API there.
