import { createSignal } from 'solid-js';
import { ApiError, request } from '../server/http';

/**
 * The email sign-in of a self-hosted server (runtime feature email_sign_in):
 * an account that exists only on that server. The page keeps its session token
 * in localStorage together with the server that gave it, and sends it nowhere
 * else. The server ends a session after 30 days; the page learns it from a 401
 * and keeps the email, so signing in again needs only the password.
 *
 * As in sessions.ts, reads go to a plain copy that a write changes at once,
 * and a signal makes them reactive.
 */

export const EMAIL_SESSION_KEY = 'pm-email-session';

export interface EmailUser {
  id: string;
  email: string;
  name: string | null;
}

interface Saved {
  /** Where the account lives; its token goes only there. */
  server: string;
  user: EmailUser;
  /** Null once the session is over. */
  token: string | null;
}

export type EmailSession = ReturnType<typeof createEmailSession>;

function readSaved(storage: Storage | null): Saved | null {
  try {
    const v = JSON.parse(storage?.getItem(EMAIL_SESSION_KEY) ?? 'null') as Partial<Saved> | null;
    if (!v || typeof v.server !== 'string' || typeof v.user?.id !== 'string' || typeof v.user.email !== 'string') return null;
    return { server: v.server, user: userOf(v.user), token: typeof v.token === 'string' && v.token ? v.token : null };
  } catch {
    return null;
  }
}

const userOf = (u: { id: string; email: string; name?: unknown }): EmailUser => ({ id: u.id, email: u.email, name: typeof u.name === 'string' && u.name ? u.name : null });

/** What a refused sign-in or sign-up means for the person at the form. */
function explain(err: unknown): Error {
  if (!(err instanceof ApiError)) return err instanceof Error ? err : new Error(String(err));
  if (err.status === 401) return new Error('Wrong email or password.');
  if (err.status === 403) return new Error('This server takes no new accounts. Ask whoever runs it for one.');
  if (err.status === 409) return new Error('This email already has an account here. Sign in instead.');
  if (err.status === 429) return new Error('Too many failed attempts. Wait a few minutes and try again.');
  if (err.code === 'NETWORK' || err.code === 'TIMEOUT') return new Error('The server did not answer. Check the connection and try again.');
  return err;
}

export function createEmailSession(opts: { storage: Storage | null; baseUrl: () => string }) {
  let current = readSaved(opts.storage);
  const [version, setVersion] = createSignal(0);
  /** Every token this page has held, so a new sign-in of the same user is known as theirs. */
  const holders = new Map<string, string>();
  const remember = () => void (current?.token && holders.set(current.token, current.user.id));
  remember();

  /** The server the page works with now. */
  const server = () => {
    try {
      return new URL(opts.baseUrl() || location.origin, location.origin).href.replace(/\/+$/, '');
    } catch {
      return '';
    }
  };
  const here = (): Saved | null => {
    version();
    return current && current.server === server() ? current : null;
  };
  const commit = (next: Saved | null): void => {
    current = next;
    remember();
    try {
      if (next) opts.storage?.setItem(EMAIL_SESSION_KEY, JSON.stringify(next));
      else opts.storage?.removeItem(EMAIL_SESSION_KEY);
    } catch {
      // storage full or blocked: the sign-in lasts for this page
    }
    setVersion((v) => v + 1);
  };
  /** A request with the given token only, whatever else the page is signed in with. */
  const call = <T>(base: string, method: 'GET' | 'POST', path: string, body?: unknown, token?: string) =>
    request<T>({ baseUrl: () => base, token: () => token }, method, path, body, { timeoutMs: 10_000, ...(body === undefined ? {} : { carriesSecret: true }) });

  const enter = async (path: '/api/auth/login' | '/api/auth/register', email: string, password: string): Promise<void> => {
    const at = server();
    let answer: { user: { id: string; email: string; name?: unknown }; token: string };
    try {
      answer = await call(at, 'POST', path, { email: email.trim(), password });
    } catch (err) {
      throw explain(err);
    }
    commit({ server: at, user: userOf(answer.user), token: answer.token });
  };
  /** The session is over; a newer one stays. */
  const end = (token = current?.token): void => {
    if (current?.token && current.token === token) commit({ ...current, token: null });
  };

  return {
    /** "in", "ended" (the server refused the session) or "none" on the server the page works with. */
    state: (): 'in' | 'ended' | 'none' => {
      const s = here();
      return s ? (s.token ? 'in' : 'ended') : 'none';
    },
    token: (): string | undefined => here()?.token ?? undefined,
    user: (): EmailUser | null => {
      const s = here();
      return s?.token ? s.user : null;
    },
    /** The email of the session that is over, for the form. */
    lastEmail: (): string => here()?.user.email ?? '',
    holderOf: (token: string): string | null => holders.get(token) ?? null,
    signIn: (email: string, password: string) => enter('/api/auth/login', email, password),
    signUp: (email: string, password: string) => enter('/api/auth/register', email, password),
    end,
    /** Ends the session here at once and on the server. */
    async signOut(): Promise<void> {
      const s = here();
      if (!s) return;
      commit(null);
      if (s.token) await call(s.server, 'POST', '/api/auth/logout', undefined, s.token).catch(() => undefined);
    },
    /** Asks the server whether the saved session still holds. No answer leaves it as it is. */
    async check(): Promise<void> {
      const s = here();
      if (!s?.token) return;
      try {
        const { user } = await call<{ user: { id: string; email: string; name?: unknown } }>(s.server, 'GET', '/api/auth/me', undefined, s.token);
        const now = userOf(user);
        if (current?.token === s.token && JSON.stringify(now) !== JSON.stringify(s.user)) commit({ ...s, user: now });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'UNAUTHORIZED') end(s.token);
      }
    },
    /** Another tab signed in or out. */
    reload(): void {
      current = readSaved(opts.storage);
      remember();
      setVersion((v) => v + 1);
    },
  };
}
