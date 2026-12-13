import {
  createContext,
  type PropsWithChildren,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';

import { useStorageState } from '@/hooks/use-storage-state';
import {
  AuthApiError,
  type AuthUser,
  deleteAccountWithPassword,
  fetchCurrentUser,
  loginWithEmail,
  logoutAllSessions,
  logoutSession,
  registerWithEmail,
  removeAvatar as removeAvatarRequest,
  resendVerificationEmail,
  updateProfile as updateProfileRequest,
  uploadAvatar as uploadAvatarRequest,
  verifyEmailWithCode,
} from '@/lib/auth-api';

const SESSION_STORAGE_KEY = 'siso_session';

type VerifiedSession = {
  token: string;
  user: AuthUser | null;
};

type AuthContextValue = {
  session: string | null;
  user: AuthUser | null;
  isLoading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  signOutAll: () => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  verifyEmail: (code: string) => Promise<void>;
  resendVerification: () => Promise<void>;
  /** Sets (or clears, with `null`) the username and refreshes the cached user. */
  updateUsername: (username: string | null) => Promise<void>;
  /** Uploads a new profile photo, or removes it with `null`, and refreshes the cached user. */
  updateAvatar: (image: Blob | null) => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function useSession() {
  const value = use(AuthContext);
  if (!value) {
    throw new Error('useSession must be wrapped in a <SessionProvider />');
  }
  return value;
}

export function SessionProvider({ children }: PropsWithChildren) {
  const [[isStorageLoading, session], setSession] = useStorageState(SESSION_STORAGE_KEY);
  const [verified, setVerified] = useState<VerifiedSession | null>(null);

  const needsVerification =
    !isStorageLoading && session !== null && verified?.token !== session;

  useEffect(() => {
    if (!needsVerification || !session) {
      return;
    }

    let cancelled = false;
    const tokenToVerify = session;

    fetchCurrentUser(tokenToVerify)
      .then((fetchedUser) => {
        if (cancelled) return;
        setVerified({ token: tokenToVerify, user: fetchedUser });
      })
      .catch((error) => {
        if (cancelled) return;
        if (error instanceof AuthApiError && error.status === 401) {
          setVerified(null);
          setSession(null);
        } else {
          // Offline or transient error: keep token locally and mark verification settled.
          setVerified({ token: tokenToVerify, user: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [needsVerification, session, setSession]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const result = await loginWithEmail(email, password);
      setVerified({ token: result.sessionToken, user: result.user });
      setSession(result.sessionToken);
    },
    [setSession]
  );

  const signUp = useCallback(
    async (email: string, password: string) => {
      const result = await registerWithEmail(email, password);
      setVerified({ token: result.sessionToken, user: result.user });
      setSession(result.sessionToken);
    },
    [setSession]
  );

  const signOut = useCallback(async () => {
    const activeToken = session;
    setVerified(null);
    setSession(null);
    if (activeToken) {
      try {
        await logoutSession(activeToken);
      } catch {
        // Local session is already cleared; ignore network errors during sign-out.
      }
    }
  }, [session, setSession]);

  const signOutAll = useCallback(async () => {
    const activeToken = session;
    setVerified(null);
    setSession(null);
    if (activeToken) {
      try {
        await logoutAllSessions(activeToken);
      } catch {
        // Local session is already cleared; ignore network errors during sign-out.
      }
    }
  }, [session, setSession]);

  const deleteAccount = useCallback(
    async (password: string) => {
      if (!session) {
        throw new AuthApiError('You must be signed in to delete your account.', 401);
      }
      await deleteAccountWithPassword(session, password);
      setVerified(null);
      setSession(null);
    },
    [session, setSession]
  );

  const verifyEmail = useCallback(
    async (code: string) => {
      if (!session) {
        throw new AuthApiError('You must be signed in to verify your email.', 401);
      }
      const updatedUser = await verifyEmailWithCode(session, code);
      setVerified({ token: session, user: updatedUser });
    },
    [session]
  );

  const resendVerification = useCallback(async () => {
    if (!session) {
      throw new AuthApiError('You must be signed in to verify your email.', 401);
    }
    await resendVerificationEmail(session);
  }, [session]);

  const updateUsername = useCallback(
    async (username: string | null) => {
      if (!session) {
        throw new AuthApiError('You must be signed in to edit your profile.', 401);
      }
      const updatedUser = await updateProfileRequest(session, { username });
      setVerified({ token: session, user: updatedUser });
    },
    [session]
  );

  const updateAvatar = useCallback(
    async (image: Blob | null) => {
      if (!session) {
        throw new AuthApiError('You must be signed in to change your photo.', 401);
      }
      const updatedUser = image
        ? await uploadAvatarRequest(session, image)
        : await removeAvatarRequest(session);
      setVerified({ token: session, user: updatedUser });
    },
    [session]
  );

  const user = session && verified?.token === session ? verified.user : null;
  const isLoading = isStorageLoading || needsVerification;

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user,
      isLoading,
      signIn,
      signUp,
      signOut,
      signOutAll,
      deleteAccount,
      verifyEmail,
      resendVerification,
      updateUsername,
      updateAvatar,
    }),
    [
      session,
      user,
      isLoading,
      signIn,
      signUp,
      signOut,
      signOutAll,
      deleteAccount,
      verifyEmail,
      resendVerification,
      updateUsername,
      updateAvatar,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
