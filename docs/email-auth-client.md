# Client Email & Password Authentication (`siso-client`)

This document explains how authentication, token persistence, and protected navigation work in `siso-client` (Expo / React Native for iOS, Android, and Web) and how it integrates with [`siso-backend`](./email-auth.md).

---

## Architecture & Lifecycle

`siso-client` uses **Expo Router Protected Routes** (`<Stack.Protected>`), a React 19 `SessionProvider` context, platform-aware token persistence (`expo-secure-store` on native, `localStorage` on web), and Bearer token authentication against `siso-backend`.

```mermaid
sequenceDiagram
    participant App as siso-client (_layout.tsx)
    participant Store as SecureStore / localStorage
    participant API as siso-backend (Workers)

    App->>Store: Read "siso_session" token (splash stays visible)
    alt Stored token found
        App->>API: GET /api/v1/auth/me (Authorization: Bearer)
        alt 200 OK
            API-->>App: { user }
            App->>App: Hide splash -> render <Stack.Protected guard={!!session}>
        else 401 Unauthorized
            API-->>App: 401
            App->>Store: Clear "siso_session"
            App->>App: Hide splash -> redirect to /sign-in
        end
    else No stored token
        App->>App: Hide splash -> render <Stack.Protected guard={!session}> (/sign-in)
    end
```

### Source Map

| Responsibility | File |
| :--- | :--- |
| Protected routes & root provider tree | `siso-client/src/app/_layout.tsx` |
| Sign-in screen (`/sign-in`) | `siso-client/src/app/sign-in.tsx` |
| Sign-up screen (`/sign-up`) | `siso-client/src/app/sign-up.tsx` |
| Email verification, forgot & reset password screens | `siso-client/src/app/verify-email.tsx`, `forgot-password.tsx`, `reset-password.tsx` |
| Account info, profile links, app updates & sign-out controls | `siso-client/src/app/(tabs)/profile.tsx` |
| Edit profile (username) | `siso-client/src/app/profile/edit.tsx` |
| Over-the-air update status, check & install | `siso-client/src/hooks/use-app-updates.ts`, `siso-client/src/app/profile/update-details.tsx` |
| Auth context (`SessionProvider`, `useSession`) | `siso-client/src/context/session.tsx` |
| Persistent token hook (`useStorageState`) | `siso-client/src/hooks/use-storage-state.ts` |
| Backend HTTP client (`auth-api.ts`) | `siso-client/src/lib/auth-api.ts` |
| Google Sign-In client (native Nitro / web GIS) | `siso-client/src/lib/google-auth.ts`, `google-auth.web.ts`, `src/components/google-sign-in-button.tsx`, `google-sign-in-button.web.tsx` |
| Native splash coordination | `siso-client/src/components/splash-screen-controller.tsx` |
| Animated splash overlay (`ready` gate) | `siso-client/src/components/animated-icon.tsx` |

---

## Protected Routes (`_layout.tsx`)

`siso-client/src/app/_layout.tsx` wraps the app in `ThemePreferenceProvider` and `SessionProvider`, then splits the root Expo Router `<Stack>` into two mutually exclusive `<Stack.Protected>` groups:

```tsx
<Stack screenOptions={{ headerShown: false }}>
  <Stack.Protected guard={!!session}>
    <Stack.Screen name="(tabs)" />
    <Stack.Screen name="create" />
    <Stack.Screen name="chat/[id]" />
  </Stack.Protected>

  <Stack.Protected guard={!session}>
    <Stack.Screen name="sign-in" />
    <Stack.Screen name="sign-up" />
  </Stack.Protected>
</Stack>
```

- When **unauthenticated** (`!session`), any attempt to open `/`, `/create`, `/chat/[id]`, or deep links automatically redirects to `/sign-in`.
- When **authenticated** (`!!session`), `/sign-in` and `/sign-up` are guarded off and the user lands in `(tabs)`.
- While `isLoading` is `true`:
  - **iOS / Android**: `SplashScreenController` and `AnimatedSplashOverlay` (`ready={!isLoading}`) keep the splash screen up until storage read + session verification completes—preventing any flash of `/sign-in`.
  - **Web**: `RootNavigator` renders a centered themed `ActivityIndicator` until `isLoading` resolves.

---

## Token Storage & Session Hydration

### Storage (`use-storage-state.ts`)
- Storage key: `siso_session`
- **iOS / Android**: Stored securely in the OS Keychain / Keystore via `expo-secure-store` (`SecureStore.getItemAsync`, `setItemAsync`, `deleteItemAsync`).
- **Web**: Stored in `localStorage` with `typeof localStorage !== 'undefined'` guards so Expo static web rendering (`expo export -p web`) runs cleanly without browser globals.

### Context (`session.tsx`)
`useSession()` exposes:

```ts
type AuthContextValue = {
  session: string | null;
  user: AuthUser | null; // { id, email, username, avatarUrl, emailVerified, hasPassword, createdAt }
  isLoading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signInWithGoogle: (idToken: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  signOutAll: () => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  deleteAccountWithGoogle: (googleIdToken: string) => Promise<void>;
  verifyEmail: (code: string) => Promise<void>;
  resendVerification: () => Promise<void>;
  updateUsername: (username: string) => Promise<void>; // every account has a username
  updateAvatar: (image: Blob | null) => Promise<void>; // upload, or remove with null
};
```

Key behaviors:
- **Startup verification**: When a token is loaded from storage, `SessionProvider` calls `GET /api/v1/auth/me` to hydrate `user` and confirm the session is still active.
  - On `401 Unauthorized`, the stale token is cleared from storage and `<Stack.Protected>` routes the user to `/sign-in`.
  - On transient network/offline errors, the local token is preserved so launching offline does not unexpectedly log the user out.
- **No redundant `/me` call after login/signup**: `signIn()` and `signUp()` immediately record the verified `{ token, user }` returned by `/login` or `/register`.
- **Optimistic sign-out**: `signOut()` and `signOutAll()` clear local state and storage immediately, then call `POST /api/v1/auth/logout` or `POST /api/v1/auth/logout-all` best-effort so the user is never stuck signed in if offline.

---

## Backend API Integration (`auth-api.ts`)

Base URL resolution:

```ts
export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL ?? 'https://siso-backend.sisodev-com.workers.dev'
).replace(/\/+$/, '');
```

All client auth requests use `siso-backend`'s **Native / Bearer** mode:

| Function | Endpoint | Headers |
| :--- | :--- | :--- |
| `registerWithEmail(email, password)` | `POST /api/v1/auth/register` | `Content-Type: application/json`, `X-Auth-Mode: bearer` |
| `loginWithEmail(email, password)` | `POST /api/v1/auth/login` | `Content-Type: application/json`, `X-Auth-Mode: bearer` |
| `loginWithGoogle(idToken)` | `POST /api/v1/auth/google` | `Content-Type: application/json`, `X-Auth-Mode: bearer` |
| `fetchCurrentUser(token)` | `GET /api/v1/auth/me` | `Authorization: Bearer <token>` |
| `logoutSession(token)` | `POST /api/v1/auth/logout` | `Authorization: Bearer <token>` |
| `logoutAllSessions(token)` | `POST /api/v1/auth/logout-all` | `Authorization: Bearer <token>` |
| `listConnections(token)` (`lib/connections-api.ts`) | `GET /api/v1/auth/sessions` | `Authorization: Bearer <token>` |
| `revokeConnection(token, id)` (`lib/connections-api.ts`) | `DELETE /api/v1/auth/sessions/:id` | `Authorization: Bearer <token>` |
| `deleteAccountWithPassword(token, password)` | `DELETE /api/v1/auth/me` | `Content-Type: application/json`, `Authorization: Bearer <token>` |
| `deleteAccountWithGoogle(token, googleIdToken)` | `DELETE /api/v1/auth/me` | `Content-Type: application/json`, `Authorization: Bearer <token>` |
| `verifyEmailWithCode(token, code)` | `POST /api/v1/auth/verify-email` | `Authorization: Bearer <token>` |
| `updateProfile(token, { username })` | `PATCH /api/v1/auth/me` | `Authorization: Bearer <token>` |
| `uploadAvatar(token, blob)` | `PUT /api/v1/avatar` | `Content-Type: <image type>`, `Authorization: Bearer <token>` |
| `removeAvatar(token)` | `DELETE /api/v1/avatar` | `Authorization: Bearer <token>` |
| `resendVerificationEmail(token)` | `POST /api/v1/auth/resend-verification` | `Authorization: Bearer <token>` |
| `requestPasswordReset(email)` | `POST /api/v1/auth/forgot-password` | none |
| `resetPasswordWithCode(email, code, newPassword)` | `POST /api/v1/auth/reset-password` | none |

On iOS and Android, register, login, Google sign-in and `fetchCurrentUser` also send `X-Device-Name` (`lib/device-name.ts`): the URI-encoded phone model, never the name its owner gave it. It names the device on **Profile → Connections** (`app/profile/connections.tsx`), which lists every signed-in device and signs others out.

Errors returned by the API (`{ error: "..." }`) or network failures are surfaced as typed `AuthApiError` instances with `.status` and `.message`, displayed inline in the form alert banner.

---

## Auth Screens

### Screen Flow

```mermaid
flowchart TD
    subgraph signedout["Signed out"]
        SI["/sign-in"]
        SU["/sign-up"]
        FP["/forgot-password"]
        RP["/reset-password"]
    end
    subgraph signedin["Signed in"]
        VE["/verify-email"]
        TABS["(tabs)"]
    end

    SI -->|"Create account"| SU
    SI -->|"Forgot password?"| FP
    FP -->|"code sent (202)"| RP
    RP -->|"204, all sessions revoked"| SI
    SU -->|"register OK"| VE
    SI -->|"login OK"| TABS
    VE -->|"verified or skipped"| TABS
    TABS -->|"Verify now (email unverified)"| VE
    TABS -->|"sign out / delete account"| SI
```

Entering `/sign-in` with `notice=password-reset` shows the "Password updated" banner. `/verify-email` sits in the authenticated `<Stack.Protected>` group; the other three new screens sit in the signed-out group, so the router redirects between the groups automatically when `session` changes.

- **`/sign-in` (`siso-client/src/app/sign-in.tsx`)**
  - Email & password inputs with keyboard focus chaining (`next` -> `done`), show/hide password toggle, autofill hints (`email`, `current-password`), inline validation, loading indicator, and `<Link href="/sign-up" replace>`.
- **`/sign-up` (`siso-client/src/app/sign-up.tsx`)**
  - Email, password, and confirm-password inputs matching `siso-backend` validation rules (valid email, password 8–128 characters, confirmation match), show/hide toggle, error alert banner, and `<Link href="/sign-in" replace>`.
- **`/verify-email` (`siso-client/src/app/verify-email.tsx`)** — signed-in only. Shown right after sign-up; enter the 6-digit code emailed by the backend, resend it, or skip. `useSession().verifyEmail(code)` updates the cached `user.emailVerified`. The Profile screens link back here while the email is unverified.
- **`/forgot-password` and `/reset-password`** (`forgot-password.tsx`, `reset-password.tsx`) — signed-out only. The user requests a code, then enters the code plus a new password. On success the client returns to `/sign-in` with a "Password updated" notice (all sessions were revoked server-side). Sign-in links to forgot-password.
- **`/profile/edit` (`siso-client/src/app/profile/edit.tsx`)** — signed-in only. Opened from the Username row on Profile details. Edits the username (trimmed, lowercased, 3-20 of `a-z 0-9 _`; empty is rejected; the name starts as the email's local part and can be changed here). `useSession().updateUsername()` calls `PATCH /auth/me` and refreshes the cached user; a taken name shows the server's `409` message. The Profile tab shows `@username` above the email.
- **`/profile/update-details` (`siso-client/src/app/profile/update-details.tsx`)** — signed-in only. Shows the OTA update state from `useAppUpdates()`: status, app/runtime version, channel, running update ID and publish date, and any available update, with "Check for updates" and "Download and restart". The Avatar tab has an "App updates" section with a quick check/install button and a link here. See [`ota-updates.md`](./ota-updates.md).
- Shared form pieces for these screens live in `siso-client/src/components/auth-screen.tsx`.
- **Account section (`siso-client/src/app/(tabs)/profile.tsx`)**
  - Displays the authenticated `user.email` (with a "Verify now" link when unverified), provides **Sign out** and **Sign out of all devices** (`POST /api/v1/auth/logout-all`), and includes a **Danger zone** flow for **Delete account** (`DELETE /api/v1/auth/me`) with current-password confirmation.

---

## Testing & Environment Setup

### Local Web Development (`bun client:web`)
By default, `siso-client` targets `https://siso-backend.sisodev-com.workers.dev`, whose production `ALLOWED_ORIGINS` includes `https://www.sisodev.com`, `https://sisodev.com`, and `http://localhost:8081`. When testing against a local Worker instead:

1. Start the local backend (`bun backend`, which allows `http://localhost:8081` in dev mode).
2. Point `siso-client/.env` at your local Worker URL:
   ```dotenv
   EXPO_PUBLIC_API_URL=http://localhost:5173
   ```
3. Run `bun client:web`.

*(Alternatively, add `http://localhost:8081` to `ALLOWED_ORIGINS` in `siso-backend/cloudflare.config.ts` and redeploy.)*

### Native iOS & Android Builds
`expo-secure-store` and `react-native-nitro-google-signin` (+ `react-native-nitro-modules`) include native code configured via plugins in `siso-client/app.json`, backed by Firebase project `sisodv` (`siso-client/config/firebase/google-services.json` and `GoogleService-Info.plist`, gitignored). `siso-client/app.config.js` extends `app.json` so EAS cloud builds resolve `GOOGLE_SERVICE_INFO_PLIST` and `GOOGLE_SERVICES_JSON` (uploaded as `file`-type EAS environment variables across `development`, `preview`, and `production`) while local builds fall back to `./config/firebase/...`. Rebuild your development build after native changes:

```bash
bun client:ios
# or
bun client:android
```

On **Web**, `google-auth.web.ts` and `google-sign-in-button.web.tsx` use Google Identity Services (`https://accounts.google.com/gsi/client`) with `use_fedcm_for_prompt: true` and `use_fedcm_for_button: true` against the same `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, and `siso-client/vercel.json` sets `Cross-Origin-Opener-Policy: same-origin-allow-popups` for fallback popups. Account deletion invokes `revokeGoogleAccess` (`GoogleOneTapSignIn.revokeAccess` on native; `google.accounts.id.revoke` on web) before clearing the local session.
