/**
 * Web Google Sign-In powered by Google Identity Services (`https://developers.google.com/identity`).
 * Delivers a Google OIDC ID token targeting the same `GOOGLE_WEB_CLIENT_ID` as native builds.
 */
export const GOOGLE_WEB_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ||
  '814614464704-1iitnrqacs51jt4268tc986i54itqih9.apps.googleusercontent.com';

export type GoogleSignInResult =
  | { status: 'success'; idToken: string }
  | { status: 'cancelled' };

export type GisCredentialResponse = {
  credential?: string;
  select_by?: string;
  clientId?: string;
};

export type GisButtonConfiguration = {
  type?: 'standard' | 'icon';
  theme?: 'outline' | 'filled_blue' | 'filled_black';
  size?: 'large' | 'medium' | 'small';
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
  shape?: 'rectangular' | 'pill' | 'circle' | 'square';
  logo_alignment?: 'left' | 'center';
  width?: number;
};

export type GoogleAccountsId = {
  initialize: (config: {
    client_id: string;
    callback: (response: GisCredentialResponse) => void;
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
    use_fedcm_for_prompt?: boolean;
    use_fedcm_for_button?: boolean;
  }) => void;
  renderButton: (parent: HTMLElement, options: GisButtonConfiguration) => void;
  revoke: (
    hint: string,
    callback?: (done: { successful: boolean; error?: string }) => void
  ) => void;
  disableAutoSelect: () => void;
  cancel: () => void;
};

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsId;
      };
    };
  }
}

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

let scriptPromise: Promise<GoogleAccountsId> | null = null;
let initializedClientId: string | null = null;
let activeCredentialListener: ((idToken: string) => void) | null = null;

/** Registers the active mounted web Google Sign-In button as the GIS credential receiver. */
export function setActiveGisCredentialListener(
  listener: ((idToken: string) => void) | null
): () => void {
  activeCredentialListener = listener;
  return () => {
    if (activeCredentialListener === listener) {
      activeCredentialListener = null;
    }
  };
}

/** Loads the Google Identity Services script once and initializes `google.accounts.id`. */
export async function loadGoogleIdentityServices(): Promise<GoogleAccountsId> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('Google Sign-In is only available in the browser.');
  }

  const existing = window.google?.accounts?.id;
  if (existing) {
    ensureGisInitialized(existing);
    return existing;
  }

  if (!scriptPromise) {
    scriptPromise = new Promise<GoogleAccountsId>((resolve, reject) => {
      const existingScript = document.querySelector<HTMLScriptElement>(
        `script[src="${GIS_SCRIPT_SRC}"]`
      );

      const handleLoad = () => {
        const api = window.google?.accounts?.id;
        if (!api) {
          scriptPromise = null;
          reject(new Error('Google Identity Services failed to initialize.'));
          return;
        }
        ensureGisInitialized(api);
        resolve(api);
      };

      const handleError = () => {
        scriptPromise = null;
        reject(new Error('Unable to load Google Sign-In. Check your connection and try again.'));
      };

      if (existingScript) {
        existingScript.addEventListener('load', handleLoad, { once: true });
        existingScript.addEventListener('error', handleError, { once: true });
        return;
      }

      const script = document.createElement('script');
      script.src = GIS_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.onload = handleLoad;
      script.onerror = handleError;
      document.head.appendChild(script);
    });
  }

  return scriptPromise;
}

function ensureGisInitialized(api: GoogleAccountsId): void {
  if (initializedClientId === GOOGLE_WEB_CLIENT_ID) {
    return;
  }
  api.initialize({
    client_id: GOOGLE_WEB_CLIENT_ID,
    callback: (response) => {
      if (response.credential && activeCredentialListener) {
        activeCredentialListener(response.credential);
      }
    },
    auto_select: false,
    cancel_on_tap_outside: true,
    use_fedcm_for_prompt: true,
    use_fedcm_for_button: true,
  });
  initializedClientId = GOOGLE_WEB_CLIENT_ID;
}

/**
 * Web uses the official rendered GIS button (`GoogleSignInButton`) instead of imperative prompts
 * because browsers suppress programmatic One Tap after cooldowns.
 */
export async function requestGoogleIdToken(): Promise<GoogleSignInResult> {
  throw new Error('Use the Google Sign-In button on web.');
}

/** Disables GIS auto-select so signing out does not immediately re-authenticate on web. */
export async function signOutGoogle(): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch {
    // Best-effort cleanup on sign-out.
  }
}

const GIS_REVOKE_TIMEOUT_MS = 2_500;

/**
 * Revokes Google Identity Services ID-token sharing consent on web (recommended by Google
 * when a user deletes their account), then disables GIS auto-select.
 */
export async function revokeGoogleAccess(emailHint?: string | null): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }

  const hint = emailHint?.trim();
  if (hint) {
    try {
      const api = await loadGoogleIdentityServices();
      await new Promise<void>((resolve) => {
        const timeoutId = window.setTimeout(resolve, GIS_REVOKE_TIMEOUT_MS);
        try {
          api.revoke(hint, () => {
            window.clearTimeout(timeoutId);
            resolve();
          });
        } catch {
          window.clearTimeout(timeoutId);
          resolve();
        }
      });
    } catch {
      // Best-effort: GIS script may be blocked or offline.
    }
  }

  await signOutGoogle();
}
