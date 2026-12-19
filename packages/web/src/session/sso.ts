import { createSignal } from 'solid-js';
import type { Sessions, SsoUser } from './sessions';

/**
 * Sign-in through auth.marketmaker.cc. The terminal on a *.marketmaker.cc
 * host shares the ecosystem cookie: at start the page asks the auth service
 * for a session with that cookie and keeps the JWT it gets as a session.
 * Signing in is a top-level redirect to the auth service and back. Without a
 * reachable auth service the page keeps its saved sessions and the API token.
 */

export const AUTH_URL = (import.meta.env.VITE_AUTH_URL || 'https://auth.marketmaker.cc').replace(/\/+$/, '');

/** sessionStorage flag: a sign-in started in this tab, so its result becomes the active identity. */
export const LOGIN_INTENT_KEY = 'profitmaker.sso.loginIntent';

interface SessionResponse {
  token: string;
  user_id: string;
  email: string;
  username?: string;
  services?: Record<string, string>;
  roles?: Record<string, string>;
}

export type SsoStatus = 'unknown' | 'authenticated' | 'unauthenticated';

export type Sso = ReturnType<typeof createSso>;

export function createSso(sessions: Sessions, opts: { authUrl?: string; fetch?: typeof fetch; session?: Storage | null; location?: Pick<Location, 'href'> } = {}) {
  const authUrl = (opts.authUrl ?? AUTH_URL).replace(/\/+$/, '');
  const doFetch = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const tabStorage = opts.session === undefined ? safeSessionStorage() : opts.session;
  /** The cookie was asked at least once this load: unknown and signed-out differ. */
  const [resolved, setResolved] = createSignal(false);

  const consumeIntent = (): boolean => {
    try {
      if (tabStorage?.getItem(LOGIN_INTENT_KEY) !== '1') return false;
      tabStorage.removeItem(LOGIN_INTENT_KEY);
      return true;
    } catch {
      return false;
    }
  };
  const markIntent = () => {
    try {
      tabStorage?.setItem(LOGIN_INTENT_KEY, '1');
    } catch {
      // the returned identity is then not activated by itself
    }
  };
  const toUser = (r: SessionResponse): SsoUser => ({ userId: r.user_id, email: r.email, username: r.username ?? null, roles: r.roles ?? r.services ?? {} });
  const loginUrl = (prompt: boolean) => {
    const here = encodeURIComponent((opts.location ?? window.location).href);
    return `${authUrl}/login?${prompt ? 'prompt=login&' : ''}return=${here}`;
  };
  const go = (url: string) => {
    (opts.location ?? window.location).href = url;
  };
  const revokeCookie = async () => {
    try {
      await doFetch(`${authUrl}/api/v1/auth/logout`, { method: 'POST', credentials: 'include' });
    } catch {
      // best effort; the local session goes anyway
    }
  };

  return {
    status(): SsoStatus {
      if (sessions.user()) return 'authenticated';
      return resolved() ? 'unauthenticated' : 'unknown';
    },
    /**
     * Ask the auth service for the cookie's session. A plain reload refreshes
     * that identity without making it active; right after a sign-in redirect
     * it becomes active.
     */
    async bootstrap(): Promise<void> {
      const activate = consumeIntent();
      try {
        const res = await doFetch(`${authUrl}/api/v1/auth/session`, { method: 'GET', credentials: 'include' });
        if (res.ok) {
          const data = (await res.json()) as SessionResponse;
          if (data?.token) {
            setResolved(true);
            sessions.upsert(data.token, toUser(data), { activate });
            return;
          }
        }
        if (res.status === 401) setResolved(true);
      } catch {
        // auth service unreachable: keep the saved sessions, status stays unknown
      }
    },
    /** First sign-in: an already valid cookie comes straight back. */
    login() {
      markIntent();
      go(loginUrl(false));
    },
    /** Another identity: the auth service asks for credentials again. */
    addLogin() {
      markIntent();
      go(loginUrl(true));
    },
    switchTo: (id: string) => sessions.setActive(id),
    /** Sign out the active identity (and the shared cookie); the next one stays signed in. */
    async logout() {
      await revokeCookie();
      setResolved(true);
      const active = sessions.active();
      if (active) sessions.remove(active.id);
      else sessions.clearAll();
    },
    async logoutAll() {
      await revokeCookie();
      setResolved(true);
      sessions.clearAll();
    },
  };
}

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}
