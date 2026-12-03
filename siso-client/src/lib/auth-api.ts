export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL ?? 'https://siso-backend.sisodev-com.workers.dev'
).replace(/\/+$/, '');

export type AuthUser = {
  id: string;
  email: string;
  emailVerified: boolean;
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

async function parseErrorMessage(response: Response): Promise<string> {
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

async function authFetch(path: string, init: RequestInit): Promise<Response> {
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
    },
    body: JSON.stringify({ email: email.trim(), password }),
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
