import { createClient, type Session, type User as SupabaseUser } from '@supabase/supabase-js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import ws from 'ws';
import type { WebSocketLikeConstructor } from '@supabase/realtime-js';
import type { TLSSocket } from 'node:tls';
import { getAllowedAdminEmail, getUserRole, supabasePublishableKey, supabaseUrl } from './supabase-store';
import { appendSetCookie, assertSameOrigin, HttpError, readJsonBody, sendError, sendJson } from './http-utils';

const ACCESS_COOKIE = 'ws_access';
const REFRESH_COOKIE = 'ws_refresh';
const REFRESH_MAX_AGE = 60 * 60 * 24 * 30;

export type AppUser = {
  id: string;
  email: string;
  role: 'admin' | 'viewer';
};

function authClient() {
  return createClient(supabaseUrl(), supabasePublishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: { transport: ws as unknown as WebSocketLikeConstructor },
  });
}

function authMessage(error: { message?: string; status?: number } | null, fallback: string): string {
  const message = error?.message?.toLowerCase() ?? '';
  if (message.includes('invalid login')) return 'Email or password is incorrect.';
  if (message.includes('already registered') || message.includes('already been registered')) return 'An account with this email already exists. Try logging in.';
  if (message.includes('rate limit')) return 'Too many attempts. Please wait and try again.';
  if (message.includes('password')) return 'The password does not meet the requirements. Use 8–72 characters.';
  if ((error?.status ?? 0) >= 500) return 'The authentication service is temporarily unavailable.';
  return fallback;
}

function cookies(request: IncomingMessage): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    try {
      result[name] = decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      result[name] = '';
    }
  }
  return result;
}

function secureRequest(request: IncomingMessage): boolean {
  return process.env.COOKIE_SECURE === 'true'
    || request.headers['x-forwarded-proto'] === 'https'
    || Boolean((request.socket as TLSSocket).encrypted);
}

function cookie(request: IncomingMessage, name: string, value: string, maximumAge: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maximumAge}${secureRequest(request) ? '; Secure' : ''}`;
}

export function setSessionCookies(request: IncomingMessage, response: ServerResponse, session: Session): void {
  appendSetCookie(response, cookie(request, ACCESS_COOKIE, session.access_token, Math.max(60, session.expires_in ?? 3600)));
  appendSetCookie(response, cookie(request, REFRESH_COOKIE, session.refresh_token, REFRESH_MAX_AGE));
}

export function clearSessionCookies(request: IncomingMessage, response: ServerResponse): void {
  appendSetCookie(response, cookie(request, ACCESS_COOKIE, '', 0));
  appendSetCookie(response, cookie(request, REFRESH_COOKIE, '', 0));
}

async function userFromAccessToken(accessToken: string): Promise<SupabaseUser | null> {
  const { data, error } = await authClient().auth.getUser(accessToken);
  if (!error) return data.user;
  if (error.status === 401 || error.status === 403) return null;
  throw new HttpError(503, authMessage(error, 'The authentication service could not verify this session.'));
}

async function refreshedSession(refreshToken: string): Promise<Session | null> {
  const { data, error } = await authClient().auth.refreshSession({ refresh_token: refreshToken });
  if (!error) return data.session;
  if (error.status === 400 || error.status === 401 || error.status === 403) return null;
  throw new HttpError(503, authMessage(error, 'The authentication session could not be refreshed.'));
}

async function appUser(user: SupabaseUser): Promise<AppUser> {
  return {
    id: user.id,
    email: user.email ?? '',
    role: await getUserRole(user.id),
  };
}

export async function getSessionUser(request: IncomingMessage, response: ServerResponse): Promise<AppUser | null> {
  const values = cookies(request);
  const accessToken = values[ACCESS_COOKIE];
  const refreshToken = values[REFRESH_COOKIE];
  if (accessToken) {
    const user = await userFromAccessToken(accessToken);
    if (user) return appUser(user);
  }
  if (refreshToken) {
    const session = await refreshedSession(refreshToken);
    if (session) {
      setSessionCookies(request, response, session);
      return appUser(session.user);
    }
  }
  if (accessToken || refreshToken) clearSessionCookies(request, response);
  return null;
}

export async function requireAdmin(request: IncomingMessage, response: ServerResponse): Promise<AppUser | null> {
  const user = await getSessionUser(request, response);
  if (!user) {
    sendError(response, 401, 'Log in with an Admin account to continue.');
    return null;
  }
  if (user.role !== 'admin') {
    sendError(response, 403, 'This account does not have Admin permission.');
    return null;
  }
  return user;
}

function credentials(value: Record<string, unknown>): { email: string; password: string } {
  const email = typeof value.email === 'string' ? value.email.trim().toLowerCase() : '';
  const password = typeof value.password === 'string' ? value.password : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (password.length < 8 || password.length > 72) throw new HttpError(400, 'Password must contain 8–72 characters.');
  return { email, password };
}

async function logout(request: IncomingMessage): Promise<void> {
  const accessToken = cookies(request)[ACCESS_COOKIE];
  if (!accessToken) return;
  try {
    await fetch(`${supabaseUrl()}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey: supabasePublishableKey(), Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    // Local cookies are still cleared if the remote logout cannot be reached.
  }
}

export async function handleAuthRequest(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const pathname = new URL(request.url ?? '/', 'http://worldstream.local').pathname;
  if (!pathname.startsWith('/api/auth/')) return false;
  const method = request.method ?? 'GET';

  if (pathname === '/api/auth/session' && method === 'GET') {
    sendJson(response, { user: await getSessionUser(request, response) });
    return true;
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    assertSameOrigin(request);
    await logout(request);
    clearSessionCookies(request, response);
    sendJson(response, { ok: true });
    return true;
  }
  if (pathname === '/api/auth/signup' && method === 'POST') {
    assertSameOrigin(request);
    const input = credentials(await readJsonBody(request));
    const allowedEmail = await getAllowedAdminEmail();
    if (!allowedEmail) throw new HttpError(503, 'Admin signup has not been configured.');
    if (input.email !== allowedEmail) throw new HttpError(403, 'Registration is closed for this email.');
    const { data, error } = await authClient().auth.signUp(input);
    if (error) throw new HttpError(error.status === 429 ? 429 : 400, authMessage(error, 'Signup could not be completed.'));
    if (!data.user) throw new HttpError(400, 'Signup could not be completed.');
    if (!data.session) {
      sendJson(response, { needsConfirmation: true });
      return true;
    }
    setSessionCookies(request, response, data.session);
    sendJson(response, { user: await appUser(data.user) }, 201);
    return true;
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    assertSameOrigin(request);
    const input = credentials(await readJsonBody(request));
    const { data, error } = await authClient().auth.signInWithPassword(input);
    if (error || !data.session || !data.user) {
      throw new HttpError(error?.status === 429 ? 429 : 401, authMessage(error, 'Login could not be completed.'));
    }
    setSessionCookies(request, response, data.session);
    sendJson(response, { user: await appUser(data.user) });
    return true;
  }
  if (pathname.startsWith('/api/auth/')) {
    sendError(response, 404, 'Authentication route not found.');
    return true;
  }
  return false;
}
