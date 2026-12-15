# siso-backend

Cloudflare Workers API for Siso built on the **Cloudflare Free Stack**:

- **Runtime & Routing**: Cloudflare Workers + [Hono](https://hono.dev)
- **Database**: Cloudflare D1 (SQLite)
- **File storage**: Cloudflare R2 bucket `siso-assets` (binding `AVATARS`) for profile photos, served publicly from `https://assets.sisodev.com` by this Worker (see `docs/avatar.md`)
- **Password Security**: Web Crypto API (`PBKDF2-SHA256`, 100,000 iterations, 16-byte random salt, constant-time comparison)
- **Sessions**: 256-bit opaque tokens stored as SHA-256 hashes in D1, supporting both Web (`HttpOnly` cookies + CSRF `Origin` checks) and Expo native clients (`Authorization: Bearer <token>`)
- **Email**: [Resend](https://resend.com) for verification and password-reset codes (see `docs/email-auth.md`). Needs the `RESEND_API_KEY` secret: copy `.dev.vars.example` to `.dev.vars` locally, and run `cf workers secrets update RESEND_API_KEY` for production
- **Abuse Protection**: D1-backed atomic fixed-window rate limiting (`RateLimiter` interface ready for a future Durable Objects upgrade)
- **Tooling**: Cloudflare CLI (`cf`) with typed `cloudflare.config.ts` and Workers Logs & Traces observability

> **MVP boundary**: No Cloudflare Turnstile, Google Cloud, KV, Durable Objects, or Queues are included. R2 is used only for profile photos.

## Prerequisites

- **Bun** (monorepo package manager): `bun install` from the repo root
- **Node.js 22.18+**: required by the `cf` CLI to load `cloudflare.config.ts` (do not run `cf` under `bun --bun`)

## Local development

From the monorepo root:

```bash
bun install
bun --cwd siso-backend db:migrate:local
bun backend
```

### Common commands

```bash
bun backend          # Start local Workers dev server (cf dev)
bun backend:test     # Run Vitest integration suite in workerd
bun backend:build    # Build Worker output (cf build)
bun backend:deploy   # Deploy to Cloudflare (cf deploy)
bun typecheck        # Typecheck client and backend workspaces
```

## API endpoints

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Worker and D1 connectivity check |
| `POST` | `/api/v1/auth/register` | Public (IP rate-limited) | Register with `{ email, password }` |
| `POST` | `/api/v1/auth/login` | Public (IP + email rate-limited) | Sign in with `{ email, password }` |
| `GET` | `/api/v1/auth/me` | Authenticated | Get the authenticated user profile |
| `PATCH` | `/api/v1/auth/me` | Authenticated | Change the unique `username` (`{ username }`); it can't be cleared (it is auto-assigned from the email at sign-up) |
| `DELETE` | `/api/v1/auth/me` | Authenticated (+ `{ password }`) | Permanently delete the current user & all sessions |
| `POST` | `/api/v1/auth/logout` | Authenticated | Revoke the current session |
| `POST` | `/api/v1/auth/logout-all` | Authenticated | Revoke all active sessions for the user |
| `POST` | `/api/v1/auth/verify-email` | Authenticated | Verify email with `{ code }` from the sign-up email |
| `POST` | `/api/v1/auth/resend-verification` | Authenticated (rate-limited) | Email a new verification code |
| `POST` | `/api/v1/auth/forgot-password` | Public (IP + email rate-limited) | Email a password reset code (same response whether or not the account exists) |
| `POST` | `/api/v1/auth/reset-password` | Public (IP + email rate-limited) | Reset with `{ email, code, newPassword }`; revokes all sessions |
| `GET` | `/api/v1/notes` | Authenticated | List your notes (title + preview), most recently edited first |
| `POST` | `/api/v1/notes` | Authenticated | Create a note with optional `{ title, content }` |
| `GET` | `/api/v1/notes/:id` | Authenticated | Get one note with its full content |
| `PATCH` | `/api/v1/notes/:id` | Authenticated | Update `title` and/or `content` |
| `DELETE` | `/api/v1/notes/:id` | Authenticated | Delete a note |
| `GET` | `/api/v1/reminders` | Authenticated | List your reminders, upcoming first (see `docs/automations.md`) |
| `POST` | `/api/v1/reminders` | Authenticated, verified email | Create `{ title, notes?, remindAt, repeat? }` (`repeat`: `none`/`daily`/`weekly`) |
| `PATCH` | `/api/v1/reminders/:id` | Authenticated | Update fields; a new `remindAt` reschedules it |
| `DELETE` | `/api/v1/reminders/:id` | Authenticated | Delete a reminder |
| `PUT` | `/api/v1/avatar` | Authenticated | Upload the profile photo (raw JPEG/PNG/WebP body, max 256 KB); returns `{ user }` |
| `DELETE` | `/api/v1/avatar` | Authenticated | Remove the profile photo |
| `GET` | `/avatars/:file` | Public | Serves a stored photo (used on `assets.sisodev.com`); cached for a year |

### Web vs. Expo Native auth transport

- **Web (default)**: `POST /register` and `POST /login` set an `HttpOnly; SameSite=Lax; Path=/` cookie (`siso_session`, with `Secure` enabled in production) and omit the token from the JSON body. Cookie-authenticated `POST /logout` and `POST /logout-all` require a matching `Origin` header from `ALLOWED_ORIGINS`.
- **Native mobile (iOS / Android)**: Pass header `X-Auth-Mode: bearer` on `POST /register` or `POST /login` to receive `{ user, sessionToken, expiresAt }` in the JSON body for storage in `expo-secure-store`, then authenticate requests with `Authorization: Bearer <token>`.

## Password hashing security & CPU budget review

Before deploying to production on the Cloudflare Free plan (10 ms CPU/request):

1. Keep `PBKDF2-SHA256` at **100,000 iterations** (the maximum supported by Cloudflare Workers `workerd`) with a 16-byte random salt and `crypto.subtle.timingSafeEqual`.
2. **Never weaken password hashing parameters** (such as lowering iterations) to fit within the Free-plan 10 ms CPU limit.
3. Deploy with observability enabled (`observability.enabled` and `observability.traces.enabled` are already on in `cloudflare.config.ts`), exercise `/api/v1/auth/register` and `/api/v1/auth/login`, and verify P95 CPU time in Cloudflare Workers Logs & Traces. If CPU time approaches or exceeds 10 ms in production, upgrade to the Workers Paid plan or move authentication to an external provider instead of reducing KDF strength.

## Deployment

```bash
# 1. Authenticate cf CLI (once)
npx cf auth login

# 2. Create remote D1 database (once, already provisioned as `siso-db`)
npx cf d1 create --name siso-db

# 3. Apply migrations remotely
bun --cwd siso-backend db:migrate:remote

# 4. Deploy Worker
bun backend:deploy
```

The first deploy also provisions the `siso-assets` R2 bucket and attaches the `assets.sisodev.com` custom domain (declared in `cloudflare.config.ts`; the `sisodev.com` zone must be on the same Cloudflare account). `workersDev: true` is set explicitly, because adding a custom domain would otherwise turn the `workers.dev` URL off and the apps call the API there. Always apply new migrations (step 3) **before** deploying code that needs them.
