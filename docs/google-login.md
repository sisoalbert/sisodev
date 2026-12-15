# Google Sign-In (iOS, Android & Web)

This guide documents the complete Google Sign-In architecture, setup, code structure, security rules, and deployment workflow implemented in **Siso** (`siso-client` + `siso-backend`). It is written both as the project reference and as a reusable playbook for future **Expo (iOS / Android / Web) + Cloudflare Workers (Hono + D1 + R2)** apps.

---

## Architecture Overview

- **Auth stays custom on Cloudflare Workers + D1.** Firebase is used **only** for the Google project and native config files (`google-services.json` and `GoogleService-Info.plist`)—**no** Firebase JS SDK, `@react-native-firebase/*`, or Firebase Auth is installed. Using a Firebase project now also prepares Android for future `expo-notifications` (FCM v1) on the same project.
- **Native (iOS & Android):** [`react-native-nitro-google-signin`](https://github.com/react-native-nitro-google-sign-in/google-signin) (+ `react-native-nitro-modules`) uses Android Credential Manager and the iOS Google Sign-In SDK to return a Google OIDC `idToken`.
- **Web:** [Google Identity Services (GIS)](https://developers.google.com/identity) (`https://accounts.google.com/gsi/client`) renders the official Sign in with Google button (with FedCM enabled) and returns a Google OIDC `idToken` targeting the **same Web OAuth 2.0 Client ID**.
- **Backend:** One unified endpoint (`POST /api/v1/auth/google`) cryptographically verifies the `idToken` (RS256 against Google's public JWKS via Web Crypto API), resolves or auto-links the local `users` row, seeds the Google avatar into R2 on first sign-in/link, and issues a normal opaque `siso_session` token (Cookie or Bearer).

```mermaid
sequenceDiagram
    participant C as Client (iOS/Android Nitro or Web GIS)
    participant G as Google Identity / JWKS
    participant W as Cloudflare Worker (Hono)
    participant D1 as Cloudflare D1
    participant R2 as Cloudflare R2 (AVATARS)

    C->>G: Sign in with Google (Web Client ID)
    G-->>C: Signed Google OIDC idToken (JWT)
    C->>W: POST /api/v1/auth/google { idToken }
    W->>G: GET /oauth2/v3/certs (cached JWKS)
    W->>W: Verify RS256 + iss, aud, exp, email_verified
    W->>D1: Lookup oauth_identities(sub) or link/create users(email)
    opt First sign-up or first link with no avatar
        W->>G: Fetch picture (*.googleusercontent.com, max 256 KB)
        W->>R2: Put avatars/<hex>.<ext>
        W->>D1: Set users.avatar_key
    end
    W->>D1: Create session (SHA-256 token hash)
    W-->>C: 200/201 { user, sessionToken, expiresAt } (or Set-Cookie)
```

### Source Map

| Area | File |
| :--- | :--- |
| D1 migration (`oauth_identities` table) | `siso-backend/migrations/0008_oauth_identities.sql` |
| Worker `GOOGLE_WEB_CLIENT_ID` binding | `siso-backend/cloudflare.config.ts` |
| Google OIDC RS256 + JWKS verifier | `siso-backend/src/lib/google-oidc.ts` |
| Google avatar SSRF-safe R2 importer | `siso-backend/src/lib/avatars.ts` (`importGoogleAvatar`) |
| Passwordless sentinel & helper | `siso-backend/src/lib/crypto.ts` (`OAUTH_ONLY_PASSWORD_HASH`, `hasPasswordHash`) |
| Auth routes (`POST /google`, `POST /login`, `DELETE /me`) | `siso-backend/src/routes/auth.ts` |
| `AuthUser.hasPassword` session hydration | `siso-backend/src/lib/sessions.ts` |
| OAuth & delete-confirmation validators | `siso-backend/src/lib/validation.ts` |
| Rate limits (`googleAuthIp`) | `siso-backend/src/lib/rate-limit.ts` |
| Backend integration tests | `siso-backend/test/google-auth.test.ts` |
| Native Google Sign-In wrapper (Nitro) | `siso-client/src/lib/google-auth.ts` |
| Web Google Sign-In wrapper (GIS + FedCM) | `siso-client/src/lib/google-auth.web.ts` |
| Native Google button | `siso-client/src/components/google-sign-in-button.tsx` |
| Web Google button (GIS `renderButton`) | `siso-client/src/components/google-sign-in-button.web.tsx` |
| Client API & session context | `siso-client/src/lib/auth-api.ts`, `siso-client/src/context/session.tsx` |
| Sign-in, Sign-up & Delete account UI | `siso-client/src/app/sign-in.tsx`, `sign-up.tsx`, `profile/settings.tsx` |
| Expo plugins & EAS dynamic config | `siso-client/app.json`, `siso-client/app.config.js` |
| Web COOP header (GIS fallback popups) | `siso-client/vercel.json` |

---

## 1. Firebase, Google Cloud & Play Console Setup

### A. Firebase CLI (iOS & Android Apps + Config Files)

Always use `npx -y firebase-tools@latest`. Verify the active Google account owns your target Firebase project (`sisodv` in Siso):

```bash
npx -y firebase-tools@latest login:list --non-interactive
npx -y firebase-tools@latest projects:list --non-interactive
```

Create the iOS and Android apps matching your `ios.bundleIdentifier` and `android.package` (`com.questerstudios.siso`):

```bash
npx -y firebase-tools@latest apps:create IOS "Siso iOS" \
  --bundle-id com.questerstudios.siso --project sisodv --non-interactive

npx -y firebase-tools@latest apps:create ANDROID "Siso Android" \
  --package-name com.questerstudios.siso --project sisodv --non-interactive
```

### B. Android SHA-1 Fingerprints (Avoid `DEVELOPER_ERROR`)

Google Sign-In on Android validates the signing certificate SHA-1 for every build variant. Missing SHA-1s cause `DEVELOPER_ERROR` at runtime.

1. **Local debug keystores:**
   ```bash
   # Expo / React Native project debug keystore
   keytool -list -v -keystore siso-client/android/app/debug.keystore \
     -alias androiddebugkey -storepass android -keypass android | grep SHA1

   # Machine-global Android debug keystore
   keytool -list -v -keystore ~/.android/debug.keystore \
     -alias androiddebugkey -storepass android -keypass android | grep SHA1
   ```
2. **Play Console & EAS keystores** (after creating the app in Play Console and running your first EAS Android build):
   - Open Google Play Console → **Test and release → App integrity → Manage Play app signing**.
   - Note that Google Play's **Quantum-ready (beta)** app signing exposes multiple keys—register **all** classical signing SHA-1s plus the upload key SHA-1:
     - **App signing key (In use — Classical)**
     - **Previous app signing key / Digital Asset Links key** (if present)
     - **Upload key certificate** (matches the EAS upload keystore for direct APK/internal builds)
3. **Register every SHA-1 in Firebase and download fresh config files:**
   ```bash
   npx -y firebase-tools@latest apps:android:sha:create <ANDROID_APP_ID> <SHA1> \
     --project sisodv --non-interactive

   # Verify all registered hashes
   npx -y firebase-tools@latest apps:android:sha:list <ANDROID_APP_ID> \
     --project sisodv --non-interactive

   # Download config files (remove existing files first; --out will not overwrite)
   mkdir -p siso-client/config/firebase
   rm -f siso-client/config/firebase/google-services.json siso-client/config/firebase/GoogleService-Info.plist

   npx -y firebase-tools@latest apps:sdkconfig ANDROID <ANDROID_APP_ID> \
     --project sisodv --out siso-client/config/firebase/google-services.json --non-interactive

   npx -y firebase-tools@latest apps:sdkconfig IOS <IOS_APP_ID> \
     --project sisodv --out siso-client/config/firebase/GoogleService-Info.plist --non-interactive
   ```
4. **Extract the Web OAuth 2.0 Client ID** from `google-services.json` (`oauth_client` entry with `client_type: 3`, e.g. `814614464704-....apps.googleusercontent.com`).

> **Why we don't commit Firebase config files:** `.gitignore` ignores `siso-client/config/firebase/`, and both `.vercelignore` files exclude `config/firebase`, `GoogleService-Info.plist`, and `google-services.json`. EAS cloud builds receive them via secret `file`-type EAS environment variables (see Section 2).

### C. Google Cloud Console (Google Auth Platform)

In the linked GCP project (`sisodv`):

1. **Google Auth Platform → Clients → Web OAuth 2.0 Client** (`client_type: 3`):
   - Add **Authorized JavaScript origins** (required for Web GIS):
     - `https://www.yourdomain.com`
     - `https://yourdomain.com`
     - `http://localhost:8081`
     - `http://localhost` *(GIS explicitly requires bare `http://localhost` alongside port-qualified localhost)*
2. **Google Auth Platform → Branding:**
   - Set **App name**, **User support email**, **Application home page**, **Privacy policy link**, **Terms of service link**, **Authorized domains** (`yourdomain.com`), and **Developer contact email**.
   - Verify all policy URLs return HTTP 200 before saving.
   - *(Optional for verified custom logo/name)* Verify domain ownership in [Google Search Console](https://search.google.com/search-console) under the project owner account and submit **Verify branding**.
3. **Google Auth Platform → Audience:**
   - Set **User type** to **External**. While in **Testing**, add test emails; once **In production**, any Google account can sign in (no sensitive/restricted scopes are requested, so OAuth data-access verification is not required).

---

## 2. Expo Native Setup & EAS Cloud Builds

### Install & Plugin Configuration

Install both packages using Expo's resolver (`bunx expo install` in Bun workspaces):

```bash
cd siso-client
bunx expo install react-native-nitro-google-signin react-native-nitro-modules
```

> **Development build required:** Nitro Modules contain native C++/Swift/Kotlin code and **do not run in Expo Go**. Rebuild native binaries after installing (`bun client:ios`, `bun client:android`, or `eas build`).

In `siso-client/app.json`:
- Add `"react-native-nitro-google-signin"` to `expo.plugins`.
- Point `expo.ios.googleServicesFile` to `"./config/firebase/GoogleService-Info.plist"` and `expo.android.googleServicesFile` to `"./config/firebase/google-services.json"`.
- **Expo SDK 58+ SceneDelegate note:** UIKit scene lifecycle (`ExpoAppSceneDelegate`) is enabled by default in SDK 58+—do **not** add `expo-build-properties`'s `enableSceneSupport: true`.

The `react-native-nitro-google-signin` config plugin automatically:
- Copies `GoogleService-Info.plist` into the iOS target and adds `REVERSED_CLIENT_ID` (`com.googleusercontent.apps.<IOS_CLIENT_ID>`) to `Info.plist` `CFBundleURLSchemes`.
- Patches `ios/Podfile` with `:modular_headers => true` for `AppCheckCore`, `GoogleUtilities`, and `RecaptchaInterop`.
- Copies `google-services.json` to `android/app/` and applies the `com.google.gms.google-services` Gradle plugin.

### Critical iOS Gotcha: Pass `webClientId` Explicitly (Don't Use `'autoDetect'`)

Firebase's generated `GoogleService-Info.plist` contains `CLIENT_ID` and `REVERSED_CLIENT_ID`, **not** `WEB_CLIENT_ID`. Calling `GoogleOneTapSignIn.configure({ webClientId: 'autoDetect' })` throws `notConfigured` on iOS.

Instead, pass `webClientId` explicitly via `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` while letting the plugin supply iOS `CLIENT_ID` and `REVERSED_CLIENT_ID` from the plist:

```ts
GoogleOneTapSignIn.configure({
  webClientId: GOOGLE_WEB_CLIENT_ID,
});
```

### Dynamic Config (`app.config.js`) + EAS File Environment Variables

Because `siso-client/config/firebase/` is gitignored, EAS cloud builds would fail without the config files. Extend `app.json` with `siso-client/app.config.js`:

```js
module.exports = ({ config }) => ({
  ...config,
  ios: {
    ...config.ios,
    googleServicesFile:
      process.env.GOOGLE_SERVICE_INFO_PLIST ??
      config.ios?.googleServicesFile ??
      './config/firebase/GoogleService-Info.plist',
  },
  android: {
    ...config.android,
    googleServicesFile:
      process.env.GOOGLE_SERVICES_JSON ??
      config.android?.googleServicesFile ??
      './config/firebase/google-services.json',
  },
});
```

Upload both files to EAS across `development`, `preview`, and `production`:

```bash
cd siso-client

bunx eas-cli env:create \
  --name GOOGLE_SERVICE_INFO_PLIST \
  --type file \
  --value ./config/firebase/GoogleService-Info.plist \
  --environment development --environment preview --environment production \
  --visibility secret --force --non-interactive

bunx eas-cli env:create \
  --name GOOGLE_SERVICES_JSON \
  --type file \
  --value ./config/firebase/google-services.json \
  --environment development --environment preview --environment production \
  --visibility secret --force --non-interactive
```

> Re-run the `GOOGLE_SERVICES_JSON` upload whenever you add new Android SHA-1 certificates in Firebase and re-download `google-services.json`.

Verify both local and EAS resolution:

```bash
cd siso-client
bunx expo config --type public --json | node -e 'const c=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(c.ios.googleServicesFile, c.android.googleServicesFile)'
GOOGLE_SERVICE_INFO_PLIST=/tmp/a.plist GOOGLE_SERVICES_JSON=/tmp/b.json bunx expo config --type public --json | node -e 'const c=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(c.ios.googleServicesFile, c.android.googleServicesFile)'
```

---

## 3. Client Implementation (Native vs. Web Platform Split)

`react-native-nitro-google-signin` calls `NitroModules.createHybridObject(...)` at module evaluation time—importing it in shared code will crash `expo export -p web`.

Follow Expo's platform-extension split so Web bundles **never** import Nitro:

- **Native (default):**
  - `src/lib/google-auth.ts`: lazy `GoogleOneTapSignIn.configure({ webClientId })`, `requestGoogleIdToken({ explicit })` (`checkPlayServices()` → `signIn()` → fallback `createAccount()` → fallback `presentExplicitSignIn()`, or direct `presentExplicitSignIn()` when `explicit: true`), `signOutGoogle()`, and `revokeGoogleAccess(emailHint)`.
  - `src/components/google-sign-in-button.tsx`: custom themed `Pressable` calling `requestGoogleIdToken()` (avoids native button font-clipping issues at large system font sizes and gives full control over loading state and custom labels like *"Confirm with Google"*).
- **Web (`.web.ts` / `.web.tsx`):**
  - `src/lib/google-auth.web.ts`: dynamically loads `https://accounts.google.com/gsi/client` (guarded with `typeof window !== 'undefined'` for static export), initializes `google.accounts.id` once with a module-level active callback listener (so SPA route transitions between `/sign-in`, `/sign-up`, and `/profile/settings` always route credentials to the currently mounted button), and exposes `signOutGoogle()` (`disableAutoSelect()`) + `revokeGoogleAccess(emailHint)` (`google.accounts.id.revoke` with a 2.5 s timeout).
  - `src/components/google-sign-in-button.web.tsx`: renders Google's official button via `google.accounts.id.renderButton(...)` (sized dynamically up to 400 px, adapting `filled_black` / `outline` to light/dark mode).

### Avoiding the Chrome COOP `window.postMessage` Console Warning on Web

1. Set **`use_fedcm_for_prompt: true`** **and** **`use_fedcm_for_button: true`** in `google.accounts.id.initialize(...)`. Enabling FedCM for the button switches Chrome (M125+ desktop / M128+ Android) from a cross-origin popup (`window.postMessage`) to Chrome's native FedCM chooser, completely eliminating Chrome's report-only `Cross-Origin-Opener-Policy policy would block the window.postMessage call` warning.
2. Keep `Cross-Origin-Opener-Policy: same-origin-allow-popups` in `siso-client/vercel.json` so non-FedCM browsers (Safari, Firefox) fall back cleanly to the popup flow:
   ```json
   "headers": [
     {
       "source": "/(.*)",
       "headers": [
         { "key": "Cross-Origin-Opener-Policy", "value": "same-origin-allow-popups" }
       ]
     }
   ]
   ```

---

## 4. Backend Implementation (Cloudflare Workers + Hono + D1 + R2)

### Database Design (`0008_oauth_identities.sql`)

```sql
CREATE TABLE IF NOT EXISTS oauth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  email TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(provider, provider_user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_oauth_identities_user_id ON oauth_identities(user_id);
```

- **Keyed by immutable `sub`, not email:** Google account emails can change; `oauth_identities(provider, provider_user_id)` stores the JWT `sub`.
- **Passwordless accounts without rebuilding `users`:** Instead of running a risky SQLite table rebuild (`DROP TABLE users`, which can cascade-delete child tables in D1 if foreign keys are active), passwordless accounts store the sentinel `"oauth_only"` in `users.password_hash`. `verifyPassword()` rejects any hash that does not start with `pbkdf2_sha256$`, `POST /login` runs `dummyVerifyPassword()` for constant timing, and `AuthUser.hasPassword` tells the client whether the user has a password.

### Token Verification (`src/lib/google-oidc.ts`)

- Zero external npm dependencies—uses Workers' native **Web Crypto API** (`RSASSA-PKCS1-v1_5` + `SHA-256`).
- Fetches and caches Google's JWKS from `https://www.googleapis.com/oauth2/v3/certs` respecting `Cache-Control: max-age=...`, with a 60 s cooldown forced refresh when an unseen `kid` appears (handles Google key rotation).
- Strictly validates: `alg === "RS256"`, `iss` in `{https://accounts.google.com, accounts.google.com}`, `aud` matches `GOOGLE_WEB_CLIENT_ID`, `exp`/`nbf`/`iat` within clock skew, non-empty `sub`, valid normalized `email`, and **`email_verified === true`**.
- Returns `401` for invalid/expired/unverified tokens and `503` if Google's JWKS endpoint is unreachable.

### Auto-Linking & Pre-Hijacking Defense (`POST /api/v1/auth/google`)

1. Look up `oauth_identities` by `('google', sub)` → load existing user (`200`).
2. Otherwise look up `users` by normalized `email`:
   - **Existing verified account (`email_verified === 1`):** insert `oauth_identities` row and keep `password_hash` intact so both email/password and Google sign-in work (`200`).
   - **Existing unverified account (`email_verified === 0`):** **pre-hijacking protection**—in a single `DB.batch`, overwrite `password_hash = "oauth_only"`, set `email_verified = 1`, delete all prior `sessions` and `email_tokens`, and insert `oauth_identities`. An attacker who pre-registered an unverified email with a known password loses access the moment the real mailbox owner signs in with Google.
3. Otherwise create a new verified passwordless user + `oauth_identities` row, auto-assign a username, and return `201`.

### Google Profile Photo Import into R2 (`src/lib/avatars.ts`)

- Runs **only** when `(isNewUser || newlyLinked) && !userRow.avatar_key && identity.picture`, so custom uploaded avatars and intentional removals (*Remove photo → initials*) are never overwritten on subsequent logins.
- **SSRF & safety guards:** HTTPS-only `*.googleusercontent.com` host allowlist (re-checked on every redirect hop, max 2 hops), upgrades `=s96-c` → `=s256-c`, 4 s timeout, 256 KB streaming cap (`readBoundedBytes`), and magic-byte validation (`detectImageType`: JPEG/PNG/WebP).
- Uploads to R2 `AVATARS` (`avatars/<32hex>.<ext>`) so all avatars are served immutably from `assets.sisodev.com` and deleted cleanly on account deletion.
- Best-effort: upstream CDN failures or timeouts log an error and never fail sign-in.

### Account Deletion & Google OAuth Revocation (`DELETE /api/v1/auth/me`)

- **Re-authentication:** Password accounts confirm with `{ password }`; passwordless Google accounts confirm with a fresh `{ googleIdToken }` whose verified `sub` must match a row in `oauth_identities` for `user.id`.
- **Atomic cleanup:** Single `DB.batch` deletes `conversations`, `notes`, `email_tokens`, `oauth_identities`, `sessions`, `users`, and all 10 user/email-scoped `rate_limits` keys. Durable Objects (`ChatRoom` + `UserInbox`) are purged and peers notified; R2 avatar deletion is wrapped in a logged `try/catch` so a transient R2 error never returns `500` after the D1 user row is already gone.
- **Client revocation (Google OAuth policy + App Store Guideline 5.1.1(v)):** After `DELETE /me` succeeds, `SessionProvider` calls `revokeGoogleAccess(user.email)`—`GoogleOneTapSignIn.revokeAccess(...)` on native and `google.accounts.id.revoke(...)` on web—disconnecting the app from the user's Google Account before clearing local state.

---

## 5. Verification & Deployment Order

Always deploy **backend before clients**:

```bash
# 1. Verify tests, lint, typecheck, and web bundle isolation
bun lint
bun typecheck
bun backend:test
cd siso-client && bunx expo export -p web && node scripts/patch-web-html.mjs dist
grep -rn "NitroGoogleSignin" dist/   # should return no matches

# 2. Apply D1 migrations and deploy Cloudflare Worker (cf CLI)
bun --cwd siso-backend db:migrate:local
bun --cwd siso-backend db:migrate:remote
bun backend:deploy

# 3. Deploy Web client (Vercel)
vercel --prod --yes

# 4. Rebuild native binaries (Nitro native module cannot ship via OTA alone)
bun client:ios
bun client:android
# Or cloud builds via EAS:
cd siso-client && bunx eas-cli build -p ios --profile production
cd siso-client && bunx eas-cli build -p android --profile production
```

---

## Quick Checklist for Reusing This in Another Project

- [ ] Create/select a Firebase project and register iOS + Android apps with matching bundle ID / package name.
- [ ] Add **all** Android SHA-1s (local debug keystores + EAS upload keystore + Play App Signing Classical & Previous/DAL keys), download `google-services.json` & `GoogleService-Info.plist`, and keep them gitignored.
- [ ] Configure GCP **Google Auth Platform**: Web client Authorized JS origins (including both `http://localhost:8081` and bare `http://localhost`), Branding links, External audience.
- [ ] Install `react-native-nitro-google-signin` + `react-native-nitro-modules`, configure `app.json` + `app.config.js`, and upload `GOOGLE_SERVICE_INFO_PLIST` + `GOOGLE_SERVICES_JSON` as `file`-type EAS secrets.
- [ ] Pass `webClientId` explicitly on native (don't rely on `'autoDetect'` with Firebase plists).
- [ ] Keep native Nitro code out of Web bundles via `.web.ts` / `.web.tsx` overrides; enable `use_fedcm_for_button: true` + `Cross-Origin-Opener-Policy: same-origin-allow-popups` on Web.
- [ ] Implement backend `oauth_identities` (`sub`), Web Crypto JWKS verification, pre-hijacking-safe account linking, SSRF-safe R2 avatar seeding, and passwordless `DELETE /me` + client `revokeGoogleAccess`.
- [ ] **iOS App Store reminder (Guideline 4.8):** Before submitting an iOS release with Google Sign-In to the App Store, add **Sign in with Apple** (`expo-apple-authentication`) alongside it.
