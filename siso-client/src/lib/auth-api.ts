import { deviceHeaders } from '@/lib/device-name';

export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL ?? 'https://siso-backend.sisodev-com.workers.dev'
).replace(/\/+$/, '');

export type AuthUser = {
  id: string;
  email: string;
  username: string | null;
  /** Public URL of the profile photo (served from the assets domain), or null. */
  avatarUrl: string | null;
  emailVerified: boolean;
  /** False for passwordless OAuth-only accounts (e.g. Google sign-up without a password). */
  hasPassword: boolean;
  createdAt: string;
};

export type AuthSessionResponse = {
  user: AuthUser;
  sessionToken: string;
  expiresAt: string;
};

export class AuthApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'AuthApiError';
    this.status = status;
  }
}

export async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string' && body.error.trim().length > 0) {
      return body.error;
    }
  } catch {
    // Ignore non-JSON error payloads
  }
  return `Request failed (${response.status})`;
}

export async function authFetch(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE_URL}${path}`, init);
  } catch {
    throw new AuthApiError('Unable to reach the server. Check your connection and try again.', 0);
  }
}

export async function loginWithEmail(
  email: string,
  password: string
): Promise<AuthSessionResponse> {
  const response = await authFetch('/api/v1/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Auth-Mode': 'bearer',
      ...deviceHeaders(),
    },
    body: JSON.stringify({ email: email.trim(), password }),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  return (await response.json()) as AuthSessionResponse;
}

export async function loginWithGoogle(idToken: string): Promise<AuthSessionResponse> {
  const response = await authFetch('/api/v1/auth/google', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Auth-Mode': 'bearer',
      ...deviceHeaders(),
    },
    body: JSON.stringify({ idToken }),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  return (await response.json()) as AuthSessionResponse;
}

export async function registerWithEmail(
  email: string,
  password: string
): Promise<AuthSessionResponse> {
  const response = await authFetch('/api/v1/auth/register', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Auth-Mode': 'bearer',
      ...deviceHeaders(),
    },
    body: JSON.stringify({ email: email.trim(), password }),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  return (await response.json()) as AuthSessionResponse;
}

export async function fetchCurrentUser(sessionToken: string): Promise<AuthUser> {
  const response = await authFetch('/api/v1/auth/me', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      ...deviceHeaders(),
    },
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  const data = (await response.json()) as { user: AuthUser };
  return data.user;
}

export async function logoutSession(sessionToken: string): Promise<void> {
  await authFetch('/api/v1/auth/logout', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
    },
  });
}

export async function logoutAllSessions(sessionToken: string): Promise<void> {
  await authFetch('/api/v1/auth/logout-all', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
    },
  });
}

export async function deleteAccountWithPassword(
  sessionToken: string,
  password: string
): Promise<void> {
  const response = await authFetch('/api/v1/auth/me', {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ password }),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
}

export async function deleteAccountWithGoogle(
  sessionToken: string,
  googleIdToken: string
): Promise<void> {
  const response = await authFetch('/api/v1/auth/me', {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ googleIdToken }),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
}

export async function verifyEmailWithCode(sessionToken: string, code: string): Promise<AuthUser> {
  const response = await authFetch('/api/v1/auth/verify-email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ code: code.trim() }),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  const data = (await response.json()) as { user: AuthUser };
  return data.user;
}

export async function resendVerificationEmail(sessionToken: string): Promise<void> {
  const response = await authFetch('/api/v1/auth/resend-verification', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
    },
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
}

export async function requestPasswordReset(email: string): Promise<void> {
  const response = await authFetch('/api/v1/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim() }),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
}

export async function resetPasswordWithCode(
  email: string,
  code: string,
  newPassword: string
): Promise<void> {
  const response = await authFetch('/api/v1/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), code: code.trim(), newPassword }),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
}

export async function updateProfile(
  sessionToken: string,
  input: { username: string }
): Promise<AuthUser> {
  const response = await authFetch('/api/v1/auth/me', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  const data = (await response.json()) as { user: AuthUser };
  return data.user;
}

/** Uploads a new profile photo (JPEG, PNG or WebP, max 256 KB) and returns the updated user. */
export async function uploadAvatar(sessionToken: string, image: Blob): Promise<AuthUser> {
  const response = await authFetch('/api/v1/avatar', {
    method: 'PUT',
    headers: {
      'Content-Type': image.type || 'application/octet-stream',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: image,
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  const data = (await response.json()) as { user: AuthUser };
  return data.user;
}

export async function removeAvatar(sessionToken: string): Promise<AuthUser> {
  const response = await authFetch('/api/v1/avatar', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${sessionToken}` },
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  const data = (await response.json()) as { user: AuthUser };
  return data.user;
}
