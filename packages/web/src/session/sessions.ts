import { createSignal } from 'solid-js';

/**
 * Ecosystem sign-ins (auth.marketmaker.cc): the page can hold several, one of
 * them active. Sessions stay in localStorage, under the key and in the shape
 * of the first versions, so nobody is signed out by an update; a JWT is a
 * credential and never goes to IndexedDB.
 *
 * Reads go to a plain copy and writes change it at once, so a token read right
 * after a sign-in is already the new one; a signal makes the reads reactive.
 * Another tab's change arrives through the storage event.
 */

export const SESSIONS_KEY = 'profitmaker.sso.sessions';
export const LEGACY_TOKEN_KEY = 'profitmaker.sso.token';

export interface SsoUser {
  userId: string;
  email: string;
  username: string | null;
  avatarUrl?: string | null;
  roles: Record<string, string>;
}

export interface SsoSession {
  /** Stable local id: the ecosystem user id when known. */
  id: string;
  token: string;
  user: SsoUser;
  /** Epoch ms when added or last refreshed (the React client's field). */
  addedAt: number;
  /** JWT exp in epoch ms, when the token has one. */
  expiresAt?: number;
}

export interface SessionState {
  sessions: SsoSession[];
  activeSessionId: string | null;
}

/** A token without exp lives this long from addedAt. */
export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function decodeJwt(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const parsed = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const subjectOf = (token: string): string | undefined => {
  const sub = decodeJwt(token)?.sub;
  return typeof sub === 'string' && sub ? sub : undefined;
};

export function jwtExpiresAt(token: string): number | undefined {
  const exp = decodeJwt(token)?.exp;
  return typeof exp === 'number' ? exp * 1000 : undefined;
}

/**
 * A session is stale once its deadline passed. No exp: the token lives 24 h
 * from addedAt. A corrupt exp or addedAt (not a number) is stale: such a blob
 * was damaged, and trusting it would make the token immortal.
 */
export function isSessionStale(session: SsoSession, now = Date.now()): boolean {
  if (session.expiresAt === undefined) {
    if (typeof session.addedAt !== 'number' || Number.isNaN(session.addedAt)) return true;
    return session.addedAt + DEFAULT_SESSION_TTL_MS <= now;
  }
  if (typeof session.expiresAt !== 'number' || Number.isNaN(session.expiresAt)) return true;
  return session.expiresAt <= now;
}

/** A token is renewed once this part of its life has passed. */
const RENEW_AT = 0.8;

/** When a session ends, epoch ms; 0 for a damaged one, which counts as ended. */
export function sessionEnd(session: SsoSession): number {
  const end = session.expiresAt === undefined ? session.addedAt + DEFAULT_SESSION_TTL_MS : session.expiresAt;
  return typeof end === 'number' && Number.isFinite(end) ? end : 0;
}

/** When it is time to renew a session's token, epoch ms. */
export function renewalDueAt(session: SsoSession): number {
  const end = sessionEnd(session);
  const iat = decodeJwt(session.token)?.iat;
  const start = typeof iat === 'number' ? iat * 1000 : session.addedAt;
  return start < end ? start + (end - start) * RENEW_AT : end;
}

function isSession(v: unknown): v is SsoSession {
  const s = v as Partial<SsoSession> | null;
  return !!s && typeof s.id === 'string' && typeof s.token === 'string' && !!s.user && typeof s.user === 'object';
}

function readState(storage: Storage | null): SessionState | null {
  const raw = storage?.getItem(SESSIONS_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SessionState> | null;
    if (!parsed || !Array.isArray(parsed.sessions)) return null;
    const sessions = parsed.sessions.filter(isSession);
    const active = typeof parsed.activeSessionId === 'string' ? parsed.activeSessionId : null;
    return { sessions, activeSessionId: active };
  } catch {
    return null;
  }
}

/** The legacy single token as a session, read once when no sessions are saved. */
function legacySession(storage: Storage | null): SsoSession | null {
  const token = storage?.getItem(LEGACY_TOKEN_KEY);
  if (!token) return null;
  const payload = decodeJwt(token);
  const userId = typeof payload?.sub === 'string' ? payload.sub : 'legacy';
  const roles = payload?.services && typeof payload.services === 'object' ? (payload.services as Record<string, string>) : {};
  return {
    id: userId,
    token,
    user: {
      userId,
      email: typeof payload?.email === 'string' ? payload.email : '',
      username: typeof payload?.username === 'string' ? payload.username : null,
      roles,
    },
    addedAt: Date.now(),
    ...(jwtExpiresAt(token) === undefined ? {} : { expiresAt: jwtExpiresAt(token)! }),
  };
}

export type Sessions = ReturnType<typeof createSessions>;

export function createSessions(storage: Storage | null, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  let current: SessionState = readState(storage) ?? { sessions: [], activeSessionId: null };
  if (!storage?.getItem(SESSIONS_KEY)) {
    // The legacy key stays a release as a safety net for older tabs.
    const legacy = legacySession(storage);
    if (legacy) {
      current = { sessions: [legacy], activeSessionId: legacy.id };
      save();
    }
  }
  const [version, setVersion] = createSignal(0);

  function save(): void {
    try {
      storage?.setItem(SESSIONS_KEY, JSON.stringify(current));
    } catch {
      // storage full or blocked: the sessions last for this page
    }
  }

  function commit(next: SessionState): void {
    current = next;
    save();
    setVersion((v) => v + 1);
  }

  const make = (token: string, user: SsoUser): SsoSession => {
    const id = user.userId || subjectOf(token) || `s_${now()}`;
    const exp = jwtExpiresAt(token);
    return { id, token, user: { ...user, userId: id }, addedAt: now(), ...(exp === undefined ? {} : { expiresAt: exp }) };
  };

  /** Which sessions have ended, as of the last look. */
  const ended = () => current.sessions.filter((s) => isSessionStale(s, now())).map((s) => s.id).join(' ');
  let seenEnded = ended();

  const active = (): SsoSession | null => {
    version();
    const { sessions, activeSessionId } = current;
    return (activeSessionId ? sessions.find((s) => s.id === activeSessionId) : undefined) ?? sessions[0] ?? null;
  };

  return {
    /** Every session and the active id (reactive). */
    state: (): SessionState => {
      version();
      return current;
    },
    active,
    /** The active session's token while it is not stale. */
    token(): string | undefined {
      const s = active();
      return s && !isSessionStale(s, now()) && s.token ? s.token : undefined;
    },
    /** The active user while the session is not stale. */
    user(): SsoUser | null {
      const s = active();
      return s && !isSessionStale(s, now()) ? s.user : null;
    },
    /**
     * Add or refresh a session from a fresh token. An explicit sign-in
     * activates it; a silent refresh (activate: false) keeps the selection
     * unless there is none.
     */
    upsert(token: string, user: SsoUser, { activate = true }: { activate?: boolean } = {}): SsoSession {
      const session = make(token, user);
      const { id } = session;
      const i = current.sessions.findIndex((s) => s.id === id);
      const sessions = i === -1 ? [...current.sessions, session] : current.sessions.map((s, j) => (j === i ? session : s));
      const keep = !activate && current.activeSessionId !== null && sessions.some((s) => s.id === current.activeSessionId);
      commit({ sessions, activeSessionId: keep ? current.activeSessionId : id });
      return session;
    },
    /**
     * A renewed token for an identity held here. One that is not in the list
     * was signed out meanwhile: it is not brought back. The selection stays.
     */
    renew(token: string, user: SsoUser): boolean {
      const session = make(token, user);
      if (!current.sessions.some((s) => s.id === session.id)) return false;
      commit({ ...current, sessions: current.sessions.map((s) => (s.id === session.id ? session : s)) });
      return true;
    },
    /** The session a token belongs to; one that was renewed since is found by its user. */
    holderOf(token: string): SsoSession | undefined {
      version();
      const sub = subjectOf(token);
      return current.sessions.find((s) => s.token === token) ?? (sub === undefined ? undefined : current.sessions.find((s) => s.id === sub));
    },
    /** Whether a session has ended (reactive through tick). */
    stale(session: SsoSession): boolean {
      version();
      return isSessionStale(session, now());
    },
    /** Time passes without a signal: called now and then, it tells the readers when a session has ended. */
    tick(): void {
      const next = ended();
      if (next === seenEnded) return;
      seenEnded = next;
      setVersion((v) => v + 1);
    },
    setActive(id: string): void {
      if (!current.sessions.some((s) => s.id === id) || current.activeSessionId === id) return;
      commit({ ...current, activeSessionId: id });
    },
    /** Remove one identity; the next one becomes active when it was. */
    remove(id: string): SsoSession | undefined {
      const removed = current.sessions.find((s) => s.id === id);
      const sessions = current.sessions.filter((s) => s.id !== id);
      commit({ sessions, activeSessionId: current.activeSessionId === id ? (sessions[0]?.id ?? null) : current.activeSessionId });
      return removed;
    },
    clearAll(): void {
      current = { sessions: [], activeSessionId: null };
      try {
        storage?.removeItem(SESSIONS_KEY);
        storage?.removeItem(LEGACY_TOKEN_KEY);
      } catch {
        // blocked storage
      }
      setVersion((v) => v + 1);
    },
    /** Follow another tab's sign-ins (the storage event of SESSIONS_KEY). */
    reload(): void {
      if (!storage) return;
      current = readState(storage) ?? { sessions: [], activeSessionId: null };
      setVersion((v) => v + 1);
    },
  };
}
