// Auth per docs/contracts (decision 6): a 15-minute access JWT kept only in memory, and a
// 30-day opaque refresh token that is rotated on every use. No cookies (the API is on
// another site). The refresh token has to outlive a reload, so it is the one thing kept in
// localStorage. Rotation is single-use with reuse detection, so two tabs must never
// refresh with the same token: refreshes are serialised across tabs with the Web Locks
// API, and each one re-reads the newest token from storage first.
import type { components } from './schema';
import type { PortalRole } from './portal';
import { API_URL } from './config';
import { ApiError, problemFrom } from './errors';

type Tokens = components['schemas']['Tokens'];
export type AuthResult = components['schemas']['AuthResult'] & {
  portal_role?: PortalRole;
  mfa_enabled?: boolean;
};

const RT_KEY = 'rp.refresh';
export type AuthStatus = 'unknown' | 'signed-in' | 'signed-out' | 'unavailable';

let access: { token: string; exp: number } | null = null;
let expired = false;
let status: AuthStatus = readRefresh() ? 'unknown' : 'signed-out';
const listeners = new Set<() => void>();

function readRefresh(): string | null {
  try {
    return localStorage.getItem(RT_KEY);
  } catch {
    return null;
  }
}
function writeRefresh(token: string | null) {
  try {
    if (token) localStorage.setItem(RT_KEY, token);
    else localStorage.removeItem(RT_KEY);
  } catch {
    /* storage blocked: the session lasts until the tab closes */
  }
}

function setStatus(s: AuthStatus) {
  if (s === status) return;
  status = s;
  listeners.forEach((l) => l());
}
export const getAuthStatus = () => status;
export const getSessionExpired = () => expired;
function setExpired(value: boolean) {
  if (expired === value) return;
  expired = value;
  listeners.forEach((l) => l());
}
export function subscribeAuth(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

function store(t: Tokens) {
  setExpired(false);
  access = { token: t.access_token, exp: new Date(t.access_token_expires_at).getTime() };
  writeRefresh(t.refresh_token);
  setStatus('signed-in');
}

export function clearSession() {
  setExpired(false);
  forgetCredentials();
}

function forgetCredentials() {
  access = null;
  writeRefresh(null);
  setStatus('signed-out');
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await problemFrom(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export async function signIn(email: string, password: string, mfaCode?: string): Promise<AuthResult> {
  const payload = mfaCode && mfaCode.trim() ? { email, password, mfa_code: mfaCode.trim() } : { email, password };
  const r = await post<AuthResult>('/v1/auth/sign-in', payload);
  store(r);
  return r;
}

export function requestSignupCode(email: string): Promise<void> {
  return post<void>('/v1/auth/sign-up/code', { email });
}

export async function signUp(body: {
  verification_code: string;
  email: string;
  password: string;
  display_name?: string;
  workspace_name: string;
  portal_role?: PortalRole;
}): Promise<AuthResult> {
  const r = await post<AuthResult>('/v1/auth/sign-up', body);
  store(r);
  return r;
}

export async function signOut() {
  const rt = readRefresh();
  clearSession();
  if (rt) await post('/v1/auth/sign-out', { refresh_token: rt }).catch(() => undefined);
}

let inflight: Promise<string | null> | null = null;

async function doRefresh(): Promise<string | null> {
  const rt = readRefresh();
  if (!rt) {
    if (status !== 'signed-out') clearSession();
    return null;
  }
  try {
    const t = await post<Tokens>('/v1/auth/refresh', { refresh_token: rt });
    // A slow refresh must never restore an account after sign-out or a switch.
    if (readRefresh() !== rt) return null;
    store(t);
    return t.access_token;
  } catch (e) {
    if (readRefresh() !== rt) return null;
    // 401 (expired, revoked or reused): the session is over. Anything else (offline, 5xx)
    // keeps the refresh token so the next attempt can succeed.
    if (e instanceof ApiError && e.status === 401) {
      setExpired(true);
      forgetCredentials();
    }
    else if (status === 'unknown') setStatus('unavailable');
    return null;
  }
}

/** Signed out somewhere else (another tab, or the panel beside the Agent): the session ends here too. */
function endedElsewhere(e: StorageEvent) {
  if (status === 'signed-out' || (e.key !== RT_KEY && e.key !== null) || readRefresh()) return;
  setExpired(true);
  forgetCredentials();
}
if (typeof window !== 'undefined') window.addEventListener('storage', endedElsewhere);

/** Rotate the refresh token; concurrent callers in this tab share one request. */
export function refresh(): Promise<string | null> {
  if (!inflight) {
    if (status === 'unavailable') setStatus('unknown');
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    const run = locks ? locks.request('rp-refresh', doRefresh) : doRefresh();
    inflight = Promise.resolve(run).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

/** A valid access token, refreshing if it is missing or about to expire. */
export async function accessToken(): Promise<string | null> {
  if (access && access.exp - Date.now() > 30_000) return access.token;
  return refresh();
}

// Never submit an authenticated read or mutation without an access token.
export async function requireAccessToken(rejected?: string): Promise<string> {
  const token = await (rejected && access?.token === rejected ? refresh() : accessToken());
  if (token) return token;
  if (status === 'signed-out') throw new ApiError(401, { code: 'unauthenticated', detail: 'Sign in again.' });
  throw new ApiError(503, { code: 'internal', detail: 'Could not refresh your session. Try again shortly.' });
}

/** For tests only. */
export function __resetAuth() {
  expired = false;
  access = null;
  inflight = null;
  status = readRefresh() ? 'unknown' : 'signed-out';
}
