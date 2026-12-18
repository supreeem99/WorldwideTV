export type AppUser = {
  id: string;
  email: string;
  role: 'admin' | 'viewer';
};

type AuthResponse = {
  user?: AppUser | null;
  needsConfirmation?: boolean;
};

async function errorMessage(response: Response): Promise<string> {
  const text = await response.text();
  return text.slice(0, 300) || 'The request could not be completed.';
}

function parseUser(value: unknown): AppUser {
  if (!value || typeof value !== 'object') throw new Error('The server returned an invalid account.');
  const user = value as Record<string, unknown>;
  if (typeof user.id !== 'string' || typeof user.email !== 'string' || (user.role !== 'admin' && user.role !== 'viewer')) {
    throw new Error('The server returned an invalid account.');
  }
  return { id: user.id, email: user.email, role: user.role };
}

export async function fetchSession(signal?: AbortSignal): Promise<AppUser | null> {
  const response = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store', signal });
  if (!response.ok) throw new Error(await errorMessage(response));
  const data = await response.json() as AuthResponse;
  return data.user ? parseUser(data.user) : null;
}

export async function authenticate(mode: 'login' | 'signup', email: string, password: string, signal?: AbortSignal): Promise<{ user: AppUser | null; needsConfirmation: boolean }> {
  const response = await fetch(`/api/auth/${mode}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password }),
    signal,
  });
  if (!response.ok) throw new Error(await errorMessage(response));
  const data = await response.json() as AuthResponse;
  return {
    user: data.user ? parseUser(data.user) : null,
    needsConfirmation: data.needsConfirmation === true,
  };
}

export async function logout(): Promise<void> {
  const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  if (!response.ok) throw new Error(await errorMessage(response));
}
