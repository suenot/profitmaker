import { describe, expect, it } from 'vitest';
import { createSessions, isSessionStale, LEGACY_TOKEN_KEY, SESSIONS_KEY, type SsoSession } from './sessions';
import { createSso, LOGIN_INTENT_KEY } from './sso';

function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  } as Storage;
}

const jwt = (payload: Record<string, unknown>) => `h.${btoa(JSON.stringify(payload)).replace(/=+$/, '')}.s`;
const user = (id: string) => ({ userId: id, email: `${id}@example.com`, username: null, roles: {} });

describe('sessions', () => {
  it('treats a token without exp as valid for 24 h and a corrupt deadline as stale', () => {
    const base: SsoSession = { id: 'a', token: 't', user: user('a'), addedAt: 1000 };
    expect(isSessionStale(base, 1000 + 23 * 3600_000)).toBe(false);
    expect(isSessionStale(base, 1000 + 24 * 3600_000)).toBe(true);
    expect(isSessionStale({ ...base, expiresAt: 'soon' as never }, 0)).toBe(true);
    expect(isSessionStale({ ...base, addedAt: Number.NaN }, 0)).toBe(true);
    expect(isSessionStale({ ...base, expiresAt: 5000 }, 4999)).toBe(false);
  });

  it('adds identities, keeps the selection on a silent refresh and saves in the React shape', () => {
    const storage = memStorage();
    const s = createSessions(storage, { now: () => 1000 });
    const far = Math.floor(Date.now() / 1000) + 3600;
    s.upsert(jwt({ sub: 'a', exp: far }), user('a'));
    s.upsert(jwt({ sub: 'b', exp: far }), user('b'));
    expect(s.active()?.id).toBe('b');
    s.setActive('a');
    s.upsert(jwt({ sub: 'b', exp: far, v: 2 }), user('b'), { activate: false });
    expect(s.active()?.id).toBe('a');
    expect(s.token()).toBe(jwt({ sub: 'a', exp: far }));
    const saved = JSON.parse(storage.getItem(SESSIONS_KEY)!);
    expect(saved.activeSessionId).toBe('a');
    expect(saved.sessions.map((x: SsoSession) => x.id)).toEqual(['a', 'b']);
    s.remove('a');
    expect(s.active()?.id).toBe('b');
    s.clearAll();
    expect(s.token()).toBeUndefined();
    expect(storage.getItem(SESSIONS_KEY)).toBeNull();
  });

  it('turns the legacy single token into a session once', () => {
    const storage = memStorage();
    storage.setItem(LEGACY_TOKEN_KEY, jwt({ sub: 'old', email: 'old@example.com', exp: Math.floor(Date.now() / 1000) + 60 }));
    const s = createSessions(storage);
    expect(s.user()?.email).toBe('old@example.com');
    expect(JSON.parse(storage.getItem(SESSIONS_KEY)!).activeSessionId).toBe('old');
  });

  it('follows another tab after a reload of the storage key', () => {
    const storage = memStorage();
    const a = createSessions(storage);
    const b = createSessions(storage);
    a.upsert(jwt({ sub: 'x', exp: Math.floor(Date.now() / 1000) + 60 }), user('x'));
    expect(b.user()).toBeNull();
    b.reload();
    expect(b.user()?.userId).toBe('x');
  });
});

describe('sso', () => {
  const far = Math.floor(Date.now() / 1000) + 3600;
  const answer = (status: number, body?: unknown) => async () => new Response(body === undefined ? null : JSON.stringify(body), { status });

  it('activates the cookie identity only right after a sign-in redirect', async () => {
    const storage = memStorage();
    const tab = memStorage();
    const s = createSessions(storage);
    s.upsert(jwt({ sub: 'mine', exp: far }), user('mine'));
    const body = { token: jwt({ sub: 'cookie', exp: far }), user_id: 'cookie', email: 'c@example.com' };
    const sso = createSso(s, { authUrl: 'https://auth.test', fetch: answer(200, body) as typeof fetch, session: tab });
    await sso.bootstrap();
    expect(s.active()?.id).toBe('mine');
    tab.setItem(LOGIN_INTENT_KEY, '1');
    await sso.bootstrap();
    expect(s.active()?.id).toBe('cookie');
    expect(tab.getItem(LOGIN_INTENT_KEY)).toBeNull();
    expect(sso.status()).toBe('authenticated');
  });

  it('tells signed out from unknown', async () => {
    const s = createSessions(memStorage());
    const down = createSso(s, { authUrl: 'https://auth.test', fetch: (async () => { throw new TypeError('offline'); }) as typeof fetch, session: memStorage() });
    await down.bootstrap();
    expect(down.status()).toBe('unknown');
    const out = createSso(s, { authUrl: 'https://auth.test', fetch: answer(401) as typeof fetch, session: memStorage() });
    await out.bootstrap();
    expect(out.status()).toBe('unauthenticated');
  });

  it('builds the sign-in URLs and signs out the active identity', async () => {
    const s = createSessions(memStorage());
    s.upsert(jwt({ sub: 'a', exp: far }), user('a'));
    s.upsert(jwt({ sub: 'b', exp: far }), user('b'));
    const loc = { href: 'https://terminal.test/?x=1' };
    const calls: string[] = [];
    const sso = createSso(s, { authUrl: 'https://auth.test', fetch: (async (u: string) => { calls.push(u); return new Response(null); }) as typeof fetch, session: memStorage(), location: loc });
    sso.addLogin();
    expect(loc.href).toBe('https://auth.test/login?prompt=login&return=' + encodeURIComponent('https://terminal.test/?x=1'));
    await sso.logout();
    expect(calls).toEqual(['https://auth.test/api/v1/auth/logout']);
    expect(s.active()?.id).toBe('a');
  });
});
