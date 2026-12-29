import { createSignal } from 'solid-js';
import { afterCookie, browserLocks, type Locks } from './lock';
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

/** What asking for the cookie's session gave. "other": it is an identity this page does not hold. */
export type Asked = 'renewed' | 'other' | 'signed-out' | 'failed';

/** The page starts without the auth service rather than wait longer for it. */
const ASK_TIMEOUT_MS = 10_000;

export type Sso = ReturnType<typeof createSso>;

export function createSso(sessions: Sessions, opts: { authUrl?: string; fetch?: typeof fetch; session?: Storage | null; location?: Pick<Location, 'href'>; locks?: Locks | undefined } = {}) {
  const authUrl = (opts.authUrl ?? AUTH_URL).replace(/\/+$/, '');
  const doFetch = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const locks = 'locks' in opts ? opts.locks : browserLocks();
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
  const revokeCookie = () =>
    afterCookie(locks, async () => {
      try {
        await doFetch(`${authUrl}/api/v1/auth/logout`, { method: 'POST', credentials: 'include' });
      } catch {
        // best effort; the local session goes anyway
      }
    });
  /** The cookie's session with a fresh token. The answer also moves the cookie's own end further. */
  const ask = async (): Promise<SessionResponse | 'signed-out' | 'failed'> => {
    try {
      const res = await doFetch(`${authUrl}/api/v1/auth/session?optional=1`, { method: 'GET', credentials: 'include', signal: AbortSignal.timeout(ASK_TIMEOUT_MS) });
      // 204 is the answer to ?optional=1; an older auth service still says 401.
      if (res.status === 204 || res.status === 401) return 'signed-out';
      const data = res.ok ? ((await res.json()) as SessionResponse) : null;
      return data?.token ? data : 'failed';
    } catch {
      return 'failed'; // the auth service is out of reach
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
    async bootstrap(): Promise<Asked> {
      const activate = consumeIntent();
      const got = await ask();
      if (got === 'failed') return got; // the saved sessions stay, and the status stays unknown
      setResolved(true);
      if (got === 'signed-out') return got;
      sessions.upsert(got.token, toUser(got), { activate });
      return 'renewed';
    },
    /**
     * A fresh token for the cookie's identity, if this page holds it. Only
     * through the cookie: a held token could renew itself too, but that would
     * bring back a session signed out elsewhere.
     */
    async renew(): Promise<Asked> {
      const got = await ask();
      if (got === 'failed' || got === 'signed-out') return got;
      sessions.reload(); // another tab may have signed it out while we asked
      return sessions.renew(got.token, toUser(got)) ? 'renewed' : 'other';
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
