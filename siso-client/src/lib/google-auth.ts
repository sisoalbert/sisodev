import {
  GoogleOneTapSignIn,
  isCancelledResponse,
  isErrorWithCode,
  isNoSavedCredentialFoundResponse,
  isSuccessResponse,
  statusCodes,
} from 'react-native-nitro-google-signin';

/**
 * Public Web OAuth 2.0 Client ID from Firebase/GCP project `sisodv`.
 * Passed explicitly instead of `'autoDetect'` because Firebase's `GoogleService-Info.plist`
 * omits `WEB_CLIENT_ID` by default while still supplying `CLIENT_ID` and `REVERSED_CLIENT_ID`.
 */
export const GOOGLE_WEB_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ||
  '814614464704-1iitnrqacs51jt4268tc986i54itqih9.apps.googleusercontent.com';

export type GoogleSignInResult =
  | { status: 'success'; idToken: string }
  | { status: 'cancelled' };

let configured = false;

function ensureConfigured(): void {
  if (configured) {
    return;
  }
  GoogleOneTapSignIn.configure({
    webClientId: GOOGLE_WEB_CLIENT_ID,
  });
  configured = true;
}

/**
 * Runs native Google Sign-In (Android Credential Manager / iOS GoogleSignIn SDK)
 * and returns a Google OIDC ID token for verification by `siso-backend`.
 */
export async function requestGoogleIdToken(options?: {
  explicit?: boolean;
}): Promise<GoogleSignInResult> {
  ensureConfigured();

  try {
    await GoogleOneTapSignIn.checkPlayServices();

    let response;
    if (options?.explicit) {
      response = await GoogleOneTapSignIn.presentExplicitSignIn();
    } else {
      response = await GoogleOneTapSignIn.signIn();
      if (isNoSavedCredentialFoundResponse(response)) {
        response = await GoogleOneTapSignIn.createAccount();
      }
      if (isNoSavedCredentialFoundResponse(response)) {
        response = await GoogleOneTapSignIn.presentExplicitSignIn();
      }
    }

    if (isSuccessResponse(response)) {
      if (!response.data.idToken) {
        throw new Error('Google did not return an ID token. Please try again.');
      }
      return { status: 'success', idToken: response.data.idToken };
    }

    if (isCancelledResponse(response) || isNoSavedCredentialFoundResponse(response)) {
      return { status: 'cancelled' };
    }

    return { status: 'cancelled' };
  } catch (error) {
    if (isErrorWithCode(error)) {
      if (error.code === statusCodes.SIGN_IN_CANCELLED) {
        return { status: 'cancelled' };
      }
      if (error.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
        throw new Error('Google Play Services is unavailable on this device.');
      }
      if (error.code === statusCodes.IN_PROGRESS) {
        throw new Error('Google sign-in is already in progress.');
      }
    }
    throw error instanceof Error
      ? error
      : new Error('Unable to sign in with Google. Please try again.');
  }
}

/** Clears the local Google SDK session so the user can choose a different account next time. */
export async function signOutGoogle(): Promise<void> {
  if (!configured) {
    return;
  }
  try {
    await GoogleOneTapSignIn.signOut();
  } catch {
    // Best-effort cleanup on sign-out.
  }
}

/**
 * Revokes the app's Google OAuth grant (required by Google policy on account deletion),
 * then clears the local Google SDK session. Best-effort so offline/non-Google accounts never fail.
 */
export async function revokeGoogleAccess(emailHint?: string | null): Promise<void> {
  try {
    ensureConfigured();
    const currentUser = GoogleOneTapSignIn.getCurrentUser();
    const target = currentUser?.user.id || emailHint?.trim();
    if (target) {
      await GoogleOneTapSignIn.revokeAccess(target);
    }
  } catch {
    // Best-effort: user may not have a Google grant on this device or may be offline.
  } finally {
    await signOutGoogle();
  }
}
