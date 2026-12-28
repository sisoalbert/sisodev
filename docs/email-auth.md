# Email & Password Authentication (`siso-backend`)

This document explains how email and password authentication works in `siso-backend`, including its architecture, cryptography, session lifecycle, rate limiting, security controls, and `curl` examples for both **Web (cookie)** and **Native (Bearer token)** clients.

**Production Base URL:** `https://siso-backend.sisodev-com.workers.dev`

---

## Architecture Overview

`siso-backend` runs on **Cloudflare Workers** using **Hono** for routing, **Cloudflare D1** (SQLite) for persistence, and the runtime's native **Web Crypto API** for password hashing and token generation. Transactional email (verification and password-reset codes) goes out through **Resend**.

The diagram below shows sign-in. The email flows (sign-up verification, forgot / reset password) have their own diagrams in [Email Verification & Password Reset](#email-verification--password-reset-resend).

```mermaid
sequenceDiagram
    participant C as Client (Web / iOS / Android)
    participant W as Cloudflare Worker (Hono)
    participant D1 as Cloudflare D1 (siso-db)

    C->>W: POST /api/v1/auth/login { email, password }
    W->>D1: Check IP & email rate limits (rate_limits)
    W->>D1: Lookup user by normalized email (users)
    W->>W: Web Crypto PBKDF2-SHA256 (100k iters) + timingSafeEqual
    W->>D1: Reset email failure counter & insert SHA-256(token) (sessions)
    W-->>C: 200 { user } + Set-Cookie (Web) OR { user, sessionToken, expiresAt } (Bearer)
```

### Source Map

| Area | File |
| :--- | :--- |
| Entrypoint & `/health` | `siso-backend/src/index.ts` |
| Auth routes (`/register`, `/login`, `/google`, `/me`, `/logout`, `/logout-all`, `DELETE /me`) | `siso-backend/src/routes/auth.ts` |
| Google OIDC ID token verifier (JWKS + Web Crypto RS256) | `siso-backend/src/lib/google-oidc.ts` |
| Password hashing, tokens & SHA-256 | `siso-backend/src/lib/crypto.ts` |
| Session CRUD & cookie builders | `siso-backend/src/lib/sessions.ts` |
| Signed-in devices (Profile → Connections) | `siso-backend/src/lib/connections.ts` |
| D1-backed rate limiting | `siso-backend/src/lib/rate-limit.ts` |
| Input validation & 4 KB bounded JSON parser | `siso-backend/src/lib/validation.ts` |
| Auth extraction middleware (`requireAuth`) | `siso-backend/src/middleware/auth.ts` |
| Security headers, CORS, `no-store` & CSRF checks | `siso-backend/src/middleware/security.ts` |
| Resend email sender (`sendEmail`) | `siso-backend/src/lib/email.ts` |
| Verification / reset email templates | `siso-backend/src/lib/email-templates.ts` |
| One-time email codes (create / consume) | `siso-backend/src/lib/email-tokens.ts` |
| Auto-assigned usernames (generator + collision retry) | `siso-backend/src/lib/usernames.ts` |
| Profile photo upload/remove API, public asset route | `siso-backend/src/routes/avatar.ts` (see `docs/avatar.md`) |
| Database schema migrations | `siso-backend/migrations/0001_init_auth.sql`, `0002_email_tokens.sql`, `0003_notes.sql`, `0004_usernames.sql`, `0005_avatars.sql`, `0008_oauth_identities.sql` |

---

## Database Schema (Cloudflare D1)

Defined in `siso-backend/migrations/0001_init_auth.sql`:

- **`users`**: Stores `id` (UUID v4), `email` (unique, trimmed and lowercased), `password_hash` (`pbkdf2_sha256$100000$...` or the non-verifiable sentinel `oauth_only` for passwordless OAuth accounts), `email_verified` (`0` or `1`), `username` (`0004`, unique, always set; see Usernames), `avatar_key` (`0005`, R2 object key of the profile photo or `NULL`), `created_at`, and `updated_at`.
- **`oauth_identities`** (`0008_oauth_identities.sql`): Stores external OAuth links (`id`, `user_id`, `provider`, `provider_user_id` = immutable JWT `sub`, `email`, `created_at`) with `UNIQUE(provider, provider_user_id)` and `ON DELETE CASCADE` to `users.id`.
- **`sessions`**: Stores `id` (UUID v4), `user_id` (foreign key to `users.id` with `ON DELETE CASCADE`), `token_hash` (unique SHA-256 hex digest of the raw token), `expires_at`, `created_at`, `last_seen_at`, `ip_address`, `user_agent`, and `device_name` (`0024_session_devices.sql`, the phone model from `X-Device-Name`, `NULL` for browsers). Indexed on `user_id` and `expires_at`.
- **`email_tokens`** (`0002_email_tokens.sql`): One active one-time code per `(user_id, purpose)` where `purpose` is `verify_email` or `reset_password`. Stores `code_hash` (SHA-256 of `purpose:userId:code`, never the code), `attempts`, `expires_at`, and `created_at`. Cascades on user delete.
- **`rate_limits`**: Stores `key` (primary key, hashed IP or email), `count`, and `reset_at` (Unix timestamp in seconds). Indexed on `reset_at`.
- **Sign-up origin** (`0012_audit_events.sql`): `users.signup_country`, `signup_city`, `signup_platform` (`web` / `ios` / `android` / `unknown`) and `signup_network` (Cloudflare `asOrganization`, e.g. `Google LLC`), set once at registration or Google sign-up. `NULL` for older accounts.
- **`audit_events`** (`0012_audit_events.sql`): see Account Audit Log below.

---

## Account Audit Log

`src/lib/audit.ts` records security-relevant account events in D1 so you can see where users are and what happened to an account after Cloudflare's own request logs (about 3 days) have expired.

- **Columns**: `id`, `user_id`, `event`, `method` (`password` / `google`), `country`, `city`, `platform`, `network`, `created_at`. Location and network come from `request.cf`; platform from the User-Agent (`detectPlatform`: browsers → `web`, okhttp/Dalvik → `android`, CFNetwork/Darwin → `ios`). **No raw IP, email, password or token is stored.**
- **Events**: `signup`, `login`, `login_failed`, `google_linked`, `logout`, `logout_all`, `session_revoked`, `password_reset`, `account_deleted`. A failed password login for an email with no account is recorded with `user_id = NULL`; both failure paths do the same writes so timing does not reveal whether the account exists.
- **Best-effort**: `recordAuditEvent` catches and logs (`audit_write_failed`) its own errors, so an audit failure never fails sign-in.
- **Account deletion** removes the user's audit rows in the same batch, then writes a single `account_deleted` row (no foreign key, so it outlives the user).
- **Retention**: 90 days (`AUDIT_RETENTION_DAYS`). The scheduled handler prunes old rows once an hour (on minute `00`).
- **Volume**: only auth events, a handful per user per day, to stay inside the free-plan D1 write budget. High-volume product activity (note edits, messages) should go to Workers Analytics Engine, not here.
- **Test traffic**: Google Play pre-launch report devices sign up with generated Gmail accounts from Google's network; filter them with `signup_network = 'Google LLC'`.

Example queries (`cf d1 query <database-id> --sql "..."`):

```sql
-- Where users signed up
SELECT signup_country, signup_platform, COUNT(*) FROM users GROUP BY 1, 2 ORDER BY 3 DESC;
-- One account's recent history
SELECT created_at, event, method, country, city, platform, network
  FROM audit_events WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 50;
-- Failed sign-ins in the last day, by network
SELECT network, country, COUNT(*) FROM audit_events
 WHERE event = 'login_failed' AND created_at > datetime('now', '-1 day') GROUP BY 1, 2;
```

---

## Password Hashing & Validation

### Validation Rules
- **Request size**: JSON bodies are streamed and capped at **4 KB** (`4096` bytes); oversized payloads return `413 Payload Too Large`. Exceptions: notes accept up to 256 KB of JSON, and `PUT /api/v1/avatar` accepts a raw image body up to 256 KB.
- **Email**: Trimmed, lowercased, validated against a pragmatic email pattern, and capped at **254 characters**.
- **Password**: Minimum **8 characters** on registration, maximum **128 characters** on registration and login (prevents PBKDF2 CPU exhaustion via huge inputs).

### Cryptography (`Web Crypto API`)
- **Algorithm**: `PBKDF2` with `SHA-256` at **100,000 iterations** (the maximum iteration count supported by Cloudflare Workers' `workerd` runtime).
- **Salt & key size**: Unique **16-byte** random salt (`crypto.getRandomValues`) per password and **32-byte** derived key.
- **Storage format**: Self-describing versioned string:
  ```text
  pbkdf2_sha256$100000$<base64_salt>$<base64_derived_key>
  ```
- **Constant-time verification**: Uses `crypto.subtle.timingSafeEqual` and rejects any hash whose scheme or iteration count does not match `pbkdf2_sha256` / `100000`.
- **User-enumeration timing mitigation**: When `POST /login` receives an unknown email, the Worker still runs `dummyVerifyPassword()` (a full 100,000-iteration PBKDF2 derivation against a fixed dummy salt) before returning `401 Invalid email or password`.

> **CPU budget note**: On Cloudflare's edge, 100,000-iteration PBKDF2 takes ~18–19 ms CPU time per `/register` or `/login` request, while non-hashing endpoints (`/health`, `/me`, `/logout`) take ~1 ms CPU. Never weaken iteration counts to fit under the Free plan's 10 ms CPU limit—upgrade to Workers Paid (30 s CPU limit) or offload auth before high production traffic.

---

## Session Management & Transport Modes

Sessions use **256-bit cryptographically random opaque tokens** (32 bytes from `crypto.getRandomValues`, base64url encoded). Only `SHA-256(token)` is persisted in D1 (`sessions.token_hash`), so a database leak cannot be used to hijack active sessions.

- **Lifetime**: **30 days** (`2,592,000` seconds).
- **Throttled sliding renewal**: On `validateSession()`, expired sessions are immediately deleted and rejected (`401`). Valid sessions automatically extend their 30-day expiry when fewer than **15 days** remain, and `last_seen_at` updates are throttled to at most **once per hour** to conserve D1 row-write quota.
- **Extraction order**: `requireAuth` checks the `siso_session` cookie first, then falls back to `Authorization: Bearer <token>`.

### 1. Web (Cookie) Mode — Default
- Used automatically when `X-Auth-Mode: bearer` is **not** sent.
- `POST /register` and `POST /login` set:
  ```text
  Set-Cookie: siso_session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000; Secure
  ```
  *(In local development, `COOKIE_SECURE` is `"false"` so `Secure` is omitted over HTTP.)*
- The raw token is **not** included in the JSON response body, preventing XSS scripts from reading it.
- Cookie-authenticated mutating routes (`POST /logout`, `POST /logout-all`, `DELETE /me`) enforce **CSRF protection** by verifying that the `Origin` (or `Referer` origin) matches `ALLOWED_ORIGINS`, rejecting mismatches with `403 Forbidden`.

### 2. Native / Bearer Token Mode
- Opt in by sending header `X-Auth-Mode: bearer` on `POST /register` or `POST /login`.
- No `Set-Cookie` header is returned; instead the JSON response includes `{ user, sessionToken, expiresAt }` for secure storage in mobile Keychain/Keystore (e.g. `expo-secure-store`).
- Subsequent requests authenticate via `Authorization: Bearer <sessionToken>`.
- Because browsers never auto-attach `Authorization` headers, CSRF origin checks are not required on Bearer-authenticated mutations.

---

## Rate Limiting & Security Controls

### D1-Backed Rate Limiting
Implemented via atomic SQLite upserts (`INSERT ... ON CONFLICT(key) DO UPDATE ... RETURNING`) in `rate_limits`, using SHA-256 hashed IP (`CF-Connecting-IP`) and email keys:

| Action | Scope | Limit | Behavior |
| :--- | :--- | :--- | :--- |
| Register | Per IP | **5 requests / 15 min** | Consumed on every attempt; returns `429` + `Retry-After` |
| Login | Per IP | **20 requests / 15 min** | Consumed on every attempt; returns `429` + `Retry-After` |
| Google sign-in | Per IP | **20 requests / 15 min** | Consumed on every attempt; returns `429` + `Retry-After` |
| Login failures | Per email | **5 failed attempts / 15 min** | Checked *before* PBKDF2; incremented only on failure; reset on successful login |
| Delete account failures | Per email | **5 failed attempts / 15 min** | Checked *before* PBKDF2 on `DELETE /me`; incremented on wrong password |
| Forgot password | Per IP | **10 requests / 15 min** | Consumed on every attempt |
| Forgot password | Per email | **3 requests / hour** | Consumed whether or not the account exists, so the limit reveals nothing |
| Reset password | Per IP | **20 requests / 15 min** | Consumed on every attempt |
| Reset password failures | Per email | **5 failed attempts / 15 min** | Incremented on wrong code, expired code, or unknown email |
| Resend verification | Per user | **3 requests / 15 min** | Consumed on every request |
| Verify email failures | Per user | **10 failed attempts / 15 min** | Incremented on wrong or expired code |

A request over the limit writes nothing: the upsert's `DO UPDATE` is guarded by
`WHERE reset_at <= now OR count < limit`, so once a key is at its limit the statement matches no
row (a rejected call used to cost 2 rows written, one for the table and one for its `reset_at`
index) and only a read-only `SELECT reset_at` runs to compute `Retry-After`. This keeps a
misbehaving client from exhausting the free-plan 100k rows written per day.

### HTTP Security Headers & CORS
- Every response includes:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains` (when `COOKIE_SECURE="true"`)
- Every `/api/v1/auth/*` response also sets `Cache-Control: no-store` and `Pragma: no-cache`.
- CORS strictly echoes only origins listed in `ALLOWED_ORIGINS` with `Access-Control-Allow-Credentials: true` and `Vary: Origin`. Allowed methods: `GET, POST, PUT, PATCH, DELETE, OPTIONS` (`PUT` is used by the avatar upload).

---

## API Reference

| Method | Endpoint | Auth | Success Status | Description |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | `200 OK` | Checks Worker and D1 (`SELECT 1`) connectivity |
| `POST` | `/api/v1/auth/register` | Public | `201 Created` | Creates user, hashes password, starts session (`409` on duplicate email) |
| `POST` | `/api/v1/auth/login` | Public | `200 OK` | Verifies email/password, starts session (`401` on invalid credentials or passwordless accounts) |
| `POST` | `/api/v1/auth/google` | Public | `200 OK` / `201 Created` | Verifies Google OIDC `{ idToken }` (RS256 against Google JWKS, `aud === GOOGLE_WEB_CLIENT_ID`, `email_verified === true`), auto-links matching email accounts (clearing untrusted passwords & sessions if previously unverified) or creates a verified passwordless user, seeds their Google profile photo into R2 if they have no avatar yet, and starts a session |
| `GET` | `/api/v1/auth/me` | Required | `200 OK` | Returns `{ user: { id, email, username, avatarUrl, emailVerified, hasPassword, createdAt } }` (`avatarUrl` is the public `assets.sisodev.com` URL of the profile photo, or `null`) (every account has a `username`; accounts created before auto-assignment get one on their next `/me` or login) |
| `PATCH` | `/api/v1/auth/me` | Required | `200 OK` | Body `{ username }`. Changes the username and returns `{ user }`; `null` or an empty string is rejected with `400` (a username can't be cleared). `400` invalid, `409` taken, `429` after 20 updates/hour |
| `DELETE` | `/api/v1/auth/me` | Required (+ password or Google token) | `204 No Content` | Re-authenticates `{ password }` (password accounts) or `{ googleIdToken }` matching a linked Google identity (passwordless accounts), atomically deletes user, notes, OAuth identities, user/email rate-limit entries & all sessions, purges Durable Objects, clears cookie, and best-effort deletes the profile photo object from R2 |
| `PUT` / `DELETE` | `/api/v1/avatar` | Required | `200 OK` | Upload (raw JPEG/PNG/WebP body, max 256 KB) or remove the profile photo; returns `{ user }`. Details in `docs/avatar.md` |
| `POST` | `/api/v1/auth/logout` | Required | `204 No Content` | Revokes the current session (and clears cookie in cookie mode) |
| `POST` | `/api/v1/auth/logout-all` | Required | `204 No Content` | Revokes all sessions for the current user across all devices |
| `GET` | `/api/v1/auth/sessions` | Required | `200 OK` | The devices this account is signed in on: `{ sessions: [{ id, name, platform, current, pushEnabled, createdAt, lastSeenAt }] }`, this one first. `pushEnabled` and `platform` come from the session's `push_devices` row. Never returns push tokens, session tokens or IP addresses |
| `DELETE` | `/api/v1/auth/sessions/:id` | Required | `204 No Content` | Signs one other device out and stops its push (`400` for the current session, `404` if it is not yours or already gone). A chat WebSocket that device already has open lives until it disconnects, as with `logout-all` |
| `POST` | `/api/v1/auth/verify-email` | Required | `200 OK` | Body `{ code }`. Consumes the emailed code, sets `email_verified`, returns `{ user }` (`400` on wrong/expired code) |
| `POST` | `/api/v1/auth/resend-verification` | Required | `204 No Content` | Issues and emails a fresh verification code (`409` if already verified, `502` if the email provider fails) |
| `POST` | `/api/v1/auth/forgot-password` | Public | `202 Accepted` | Body `{ email }`. Always returns the same message; emails a reset code only if the account exists |
| `POST` | `/api/v1/auth/reset-password` | Public | `204 No Content` | Body `{ email, code, newPassword }`. Sets the new password, marks email verified, revokes all sessions (`400` on invalid/expired code) |

### Usernames

- Required and unique, and **auto-assigned** at registration from the part of the email before the `@` (`testing@sisodev.com` → `testing`, `Jane.Doe+news@…` → `jane_doe_news`). On a collision, short stem or reserved word it gets a random numeric suffix (`testing482`); stems shorter than 3 characters become `user` + digits. Users can change it later. Stored **lowercase**; input is trimmed and lowercased, so `Siso_Dev` and `siso_dev` are the same name.
- 3-20 characters, only `a-z`, `0-9` and `_`. A few names (`admin`, `root`, `support`, ...) are reserved.
- Uniqueness is enforced by a partial unique index (`idx_users_username`, migration `0004_usernames.sql`), (the auto-assigner relies on it to detect collisions, so concurrent sign-ups are safe). A taken name returns `409`; changing a username frees the old one. The generator is `src/lib/usernames.ts`.
- Changing it is rate limited per user (`updateProfileUser`, 20/hour).

### Common Error Statuses
- `400 Bad Request` — Invalid JSON, invalid email format, password too short (`< 8`) or too long (`> 128`)
- `401 Unauthorized` — Invalid email/password, missing/invalid/expired/revoked session
- `403 Forbidden` — Missing or disallowed `Origin` header on a cookie-authenticated `POST /logout`, `POST /logout-all`, or `DELETE /me`
- `409 Conflict` — Email already registered
- `413 Payload Too Large` — Request body exceeds 4 KB
- `429 Too Many Requests` — Rate limit exceeded (includes `Retry-After` seconds header)

---

## Email Verification & Password Reset (Resend)

Transactional email is sent through the [Resend](https://resend.com) HTTP API (`POST https://api.resend.com/emails`) from `src/lib/email.ts`. Both flows use a **6-digit one-time code** rather than a link, so they work identically in the native app and on web without deep links.

### Sign-up verification

```mermaid
sequenceDiagram
    participant C as Client
    participant W as Worker (Hono)
    participant D1 as D1
    participant R as Resend

    C->>W: POST /register { email, password }
    W->>D1: Insert user + session
    W->>D1: Upsert SHA-256(code) in email_tokens (verify_email, 30 min)
    W-)R: Send code email (failure is logged, never fails sign-up)
    W-->>C: 201 { user } + session

    C->>W: POST /verify-email { code } (authenticated)
    W->>D1: attempts + 1, constant-time compare (max 5)
    W->>D1: DELETE ... RETURNING, users.email_verified = 1
    W-->>C: 200 { user } (emailVerified: true)
```

1. `POST /register` creates the user and session, then emails a verification code (valid **30 minutes**). If Resend is down the registration still succeeds and the failure is logged; the user can call `POST /resend-verification`.
2. The client calls `POST /verify-email` with the code. A correct code is consumed (single use) and `users.email_verified` becomes `1`.
3. Verification is not currently required to use the app; `emailVerified` is exposed on the user object for gating features later.

### Forgot / reset password

```mermaid
sequenceDiagram
    participant C as Client
    participant W as Worker (Hono)
    participant D1 as D1
    participant R as Resend

    C->>W: POST /forgot-password { email }
    W-->>C: 202 same body whether or not the account exists
    Note over W,R: waitUntil: runs after the response
    W->>D1: Look up user, upsert SHA-256(code) (reset_password, 15 min)
    W-)R: Send code email (only if the user exists)

    C->>W: POST /reset-password { email, code, newPassword }
    W->>D1: attempts + 1, constant-time compare (max 5)
    W->>W: PBKDF2-SHA256 (100k iters)
    W->>D1: Update password, email_verified = 1, delete all sessions
    W-->>C: 204 No Content
    C->>W: POST /login (new password)
```

1. `POST /forgot-password { email }` always responds `202` with the same body. The user lookup, code creation, and email send happen in `ctx.waitUntil` *after* the response, so neither the body nor the response time reveals whether the account exists.
2. The code is valid for **15 minutes**. `POST /reset-password { email, code, newPassword }` validates it, hashes the new password (PBKDF2, 100k iterations), updates the user, marks the email verified (the code proves mailbox control), **deletes every session** for the user, and clears the login lockout counter. The client then signs in again.
3. Unknown email, wrong code, and expired code all return the same `400 Invalid or expired code`.

### One-time code security

- Codes are generated uniformly at random (rejection sampling, no modulo bias) and only a SHA-256 hash is stored.
- Issuing a new code replaces the previous one for the same `(user, purpose)`.
- Each code allows **5 wrong guesses**; the attempt counter is incremented *before* comparison so parallel guesses are still counted. After that the code is deleted and a new one must be requested.
- The final `DELETE ... RETURNING` is the commit point, so a code can be consumed by only one request.
- Deleting an account also deletes its outstanding codes.

### Configuration

| Name | Kind | Purpose |
| :--- | :--- | :--- |
| `RESEND_API_KEY` | `bindings.secret()` | Resend API key |
| `EMAIL_FROM` | `bindings.text()` | Sender. Dev: `Siso <onboarding@resend.dev>` (delivers only to the Resend account owner). Prod: `Siso <noreply@updates.sisodev.com>`, which requires the domain to be verified in Resend |
| `GOOGLE_WEB_CLIENT_ID` | `bindings.text()` | Public Web OAuth 2.0 Client ID from Firebase/GCP project `sisodv`, matched against Google ID token `aud` claims |

- **Local**: copy `siso-backend/.dev.vars.example` to `.dev.vars` and set `RESEND_API_KEY`. With the key left empty and `COOKIE_SECURE != "true"`, emails are printed to the `cf dev` console instead of sent.
- **Production**: set the secret with `cf workers secrets update RESEND_API_KEY`, apply the migration with `bun --cwd siso-backend db:migrate:remote`, and verify the sending domain in Resend before deploying. In production a missing key is an error (and codes are never logged).
- **Tests**: `test/mock-resend.ts` replaces `fetch` for `api.resend.com`, records outgoing emails, and can force provider failures. No real emails are sent from the test suite.

---

## `curl` Usage Examples

### Register a User

**Web (cookie) mode (default):**

```bash
curl -i -c cookies.txt -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com","password":"StrongPassword123!"}'
```

**Native / Bearer token mode** (returns `sessionToken` in the JSON response):

```bash
curl -i -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -H "X-Auth-Mode: bearer" \
  -d '{"email":"user@example.com","password":"StrongPassword123!"}'
```

### Verify the Session (`/api/v1/auth/me`)

```bash
# Cookie mode
curl -b cookies.txt https://siso-backend.sisodev-com.workers.dev/api/v1/auth/me

# Bearer mode
curl https://siso-backend.sisodev-com.workers.dev/api/v1/auth/me \
  -H "Authorization: Bearer <SESSION_TOKEN>"
```

### Login

```bash
# Cookie mode
curl -i -c cookies.txt -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com","password":"StrongPassword123!"}'

# Bearer mode
curl -i -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -H "X-Auth-Mode: bearer" \
  -d '{"email":"user@example.com","password":"StrongPassword123!"}'
```

### Logout (Current Session or All Devices)

```bash
# Cookie mode (Origin header required for CSRF protection)
curl -i -b cookies.txt -c cookies.txt -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/logout \
  -H "Origin: https://www.sisodev.com"

# Bearer mode (single session)
curl -i -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/logout \
  -H "Authorization: Bearer <SESSION_TOKEN>"

# Bearer mode (revoke all sessions for this user)
curl -i -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/logout-all \
  -H "Authorization: Bearer <SESSION_TOKEN>"
```

### Delete My Account (`DELETE /api/v1/auth/me`)

Requires current `{ "password": "..." }` confirmation:

```bash
# Cookie mode (Origin header required for CSRF protection)
curl -i -b cookies.txt -c cookies.txt -X DELETE https://siso-backend.sisodev-com.workers.dev/api/v1/auth/me \
  -H "Content-Type: application/json" \
  -H "Origin: https://www.sisodev.com" \
  -d '{"password":"StrongPassword123!"}'

# Bearer mode
curl -i -X DELETE https://siso-backend.sisodev-com.workers.dev/api/v1/auth/me \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <SESSION_TOKEN>" \
  -d '{"password":"StrongPassword123!"}'
```

### Verify Email, Forgot Password, Reset Password

```bash
# Verify (Bearer mode)
curl -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/verify-email \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{"code":"123456"}'

# Resend the verification code
curl -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/resend-verification \
  -H "Authorization: Bearer <token>"

# Request a password reset code
curl -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/forgot-password \
  -H "Content-Type: application/json" -d '{"email":"alice@example.com"}'

# Reset the password with the emailed code
curl -X POST https://siso-backend.sisodev-com.workers.dev/api/v1/auth/reset-password \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","code":"123456","newPassword":"NewStrongPassword123!"}'
```
