# Email & Password Authentication (`siso-backend`)

This document explains how email and password authentication works in `siso-backend`, including its architecture, cryptography, session lifecycle, rate limiting, security controls, and `curl` examples for both **Web (cookie)** and **Native (Bearer token)** clients.

**Production Base URL:** `https://siso-backend.sisodev-com.workers.dev`

---

## Architecture Overview

`siso-backend` runs on **Cloudflare Workers** using **Hono** for routing, **Cloudflare D1** (SQLite) for persistence, and the runtime's native **Web Crypto API** for password hashing and token generation.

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
| Auth routes (`/register`, `/login`, `/me`, `/logout`, `/logout-all`, `DELETE /me`) | `siso-backend/src/routes/auth.ts` |
| Password hashing, tokens & SHA-256 | `siso-backend/src/lib/crypto.ts` |
| Session CRUD & cookie builders | `siso-backend/src/lib/sessions.ts` |
| D1-backed rate limiting | `siso-backend/src/lib/rate-limit.ts` |
| Input validation & 4 KB bounded JSON parser | `siso-backend/src/lib/validation.ts` |
| Auth extraction middleware (`requireAuth`) | `siso-backend/src/middleware/auth.ts` |
| Security headers, CORS, `no-store` & CSRF checks | `siso-backend/src/middleware/security.ts` |
| Database schema migration | `siso-backend/migrations/0001_init_auth.sql` |

---

## Database Schema (Cloudflare D1)

Defined in `siso-backend/migrations/0001_init_auth.sql`:

- **`users`**: Stores `id` (UUID v4), `email` (unique, trimmed and lowercased), `password_hash`, `email_verified` (`0` or `1`), `created_at`, and `updated_at`.
- **`sessions`**: Stores `id` (UUID v4), `user_id` (foreign key to `users.id` with `ON DELETE CASCADE`), `token_hash` (unique SHA-256 hex digest of the raw token), `expires_at`, `created_at`, `last_seen_at`, `ip_address`, and `user_agent`. Indexed on `user_id` and `expires_at`.
- **`rate_limits`**: Stores `key` (primary key, hashed IP or email), `count`, and `reset_at` (Unix timestamp in seconds). Indexed on `reset_at`.

---

## Password Hashing & Validation

### Validation Rules
- **Request size**: JSON bodies are streamed and capped at **4 KB** (`4096` bytes); oversized payloads return `413 Payload Too Large`.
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
| Login failures | Per email | **5 failed attempts / 15 min** | Checked *before* PBKDF2; incremented only on failure; reset on successful login |
| Delete account failures | Per email | **5 failed attempts / 15 min** | Checked *before* PBKDF2 on `DELETE /me`; incremented on wrong password |

### HTTP Security Headers & CORS
- Every response includes:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains` (when `COOKIE_SECURE="true"`)
- Every `/api/v1/auth/*` response also sets `Cache-Control: no-store` and `Pragma: no-cache`.
- CORS strictly echoes only origins listed in `ALLOWED_ORIGINS` with `Access-Control-Allow-Credentials: true` and `Vary: Origin`.

---

## API Reference

| Method | Endpoint | Auth | Success Status | Description |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | `200 OK` | Checks Worker and D1 (`SELECT 1`) connectivity |
| `POST` | `/api/v1/auth/register` | Public | `201 Created` | Creates user, hashes password, starts session (`409` on duplicate email) |
| `POST` | `/api/v1/auth/login` | Public | `200 OK` | Verifies email/password, starts session (`401` on invalid credentials) |
| `GET` | `/api/v1/auth/me` | Required | `200 OK` | Returns `{ user: { id, email, emailVerified, createdAt } }` |
| `DELETE` | `/api/v1/auth/me` | Required (+ password) | `204 No Content` | Re-authenticates current `{ password }`, atomically deletes user & all sessions, clears cookie |
| `POST` | `/api/v1/auth/logout` | Required | `204 No Content` | Revokes the current session (and clears cookie in cookie mode) |
| `POST` | `/api/v1/auth/logout-all` | Required | `204 No Content` | Revokes all sessions for the current user across all devices |

### Common Error Statuses
- `400 Bad Request` — Invalid JSON, invalid email format, password too short (`< 8`) or too long (`> 128`)
- `401 Unauthorized` — Invalid email/password, missing/invalid/expired/revoked session
- `403 Forbidden` — Missing or disallowed `Origin` header on a cookie-authenticated `POST /logout`, `POST /logout-all`, or `DELETE /me`
- `409 Conflict` — Email already registered
- `413 Payload Too Large` — Request body exceeds 4 KB
- `429 Too Many Requests` — Rate limit exceeded (includes `Retry-After` seconds header)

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
