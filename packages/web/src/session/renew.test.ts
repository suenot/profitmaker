import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flush } from 'solid-js';
import { createStream } from '../server/stream';
import { FakeServer } from '../test/fakeServer';
import type { Locks } from './lock';
import { createRenewal, RENEWAL_KEY } from './renew';
import { createSessions, SESSIONS_KEY } from './sessions';
import { createSso } from './sso';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 11, 22);

const jwt = (payload: Record<string, unknown>) => `h.${btoa(JSON.stringify(payload)).replace(/=+$/, '')}.s`;
const claims = (token: string) => JSON.parse(atob(token.split('.')[1]!)) as { sub: string; exp: number };

/** The auth service as one browser sees it: a cookie of one identity, and a fresh 24 h token for it on every question. */
class FakeAuth {
  cookie: string | null = 'a';
  down = false;
  /** Answers wait until release(). */
  slow = false;
  asks: number[] = [];
  private seq = 0;
  private waiting: Array<() => void> = [];
  mint(sub: string): string {
    const iat = Math.floor(Date.now() / 1000);
    return jwt({ sub, iat, exp: iat + DAY / 1000, n: ++this.seq });
  }
  valid(token: string): string | undefined {
    const c = claims(token);
    return c.exp * 1000 > Date.now() ? c.sub : undefined;
  }
  release() {
    for (const go of this.waiting.splice(0)) go();
  }
  fetch = (async (url: string) => {
    if (this.down) throw new TypeError('Failed to fetch');
    if (String(url).endsWith('/logout')) {
      this.cookie = null;
      return new Response('{}');
    }
    this.asks.push(Date.now() - START);
    const sub = this.cookie;
    if (this.slow) await new Promise<void>((go) => this.waiting.push(go));
    if (!sub) return new Response('{}', { status: 401 });
    this.cookie = sub; // the answer sets the cookie again
    return new Response(JSON.stringify({ token: this.mint(sub), user_id: sub, email: `${sub}@example.com` }));
  }) as unknown as typeof fetch;
}

/** One browser: a storage and locks its tabs share. */
class Browser {
  auth = new FakeAuth();
  private data = new Map<string, string>();
  private tabs: Array<(key: string) => void> = [];
  private holder: Promise<unknown> | null = null;
  stops: Array<() => void> = [];

  locks = {
    request: async (_name: string, o: { ifAvailable?: boolean; signal?: AbortSignal }, work: (lock: object | null) => Promise<void>) => {
      if (this.holder && o.ifAvailable) return work(null);
      while (this.holder) {
        await Promise.race([
          this.holder,
          new Promise((_, no) => o.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')))),
        ]);
      }
      const run = work({});
      this.holder = run.catch(() => undefined);
      try {
        await run;
      } finally {
        this.holder = null;
      }
    },
  } as unknown as Locks;

  tab() {
    const mine = { hear: (_key: string) => {} };
    const heard = (key: string) => {
      for (const t of this.tabs) if (t !== tell) t(key);
    };
    const tell = (key: string) => mine.hear(key);
    this.tabs.push(tell);
    const storage = {
      getItem: (k: string) => this.data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        this.data.set(k, v);
        heard(k);
      },
      removeItem: (k: string) => {
        if (this.data.delete(k)) heard(k);
      },
    } as unknown as Storage;
    const sessions = createSessions(storage);
    mine.hear = (key) => {
      if (key === SESSIONS_KEY) sessions.reload();
    };
    const sso = createSso(sessions, { authUrl: 'https://auth.test', fetch: this.auth.fetch, session: null, locks: this.locks });
    const renewal = createRenewal({ sso, sessions, storage, locks: this.locks, lookMs: 30_000 }); // fewer timers than in the page: these tests run for days
    return {
      sessions,
      sso,
      renewal,
      storage,
      start: async () => {
        this.stops.push(renewal.start(await sso.bootstrap()));
      },
    };
  }
}

let browser: Browser;
vi.setConfig({ testTimeout: 20_000 }); // thousands of timers: slow on a busy machine
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  browser = new Browser();
});
afterEach(() => {
  for (const stop of browser.stops) stop();
  vi.useRealTimers();
});
const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  flush();
};

describe('renewing the sign-in', () => {
  it('a page open for days keeps a valid token, and its stream is never refused', async () => {
    const tab = browser.tab();
    await tab.start();
    const server = new FakeServer();
    server.tokens = new Proxy({}, { get: (_, t) => browser.auth.valid(String(t)) }) as Record<string, string>;
    const closes: number[] = [];
    const Real = server.WebSocket as unknown as new (url: string) => { serverClose(code: number): void };
    class Watched extends Real {
      override serverClose(code: number) {
        closes.push(code);
        super.serverClose(code);
      }
    }
    const stream = createStream({
      url: () => 'wss://x.test/api/v2/stream',
      token: () => tab.sessions.token() ?? undefined,
      sameUser: (a, b) => tab.sessions.holderOf(a)?.id === tab.sessions.holderOf(b)?.id,
      WebSocketImpl: Watched as unknown as typeof WebSocket,
      tokenCheckMs: MIN, // the default of a second makes three days slow to run
    });
    stream.start();
    browser.stops.push(() => stream.stop());
    await pass(1000);
    const connection = stream.connectionId();
    let renewed = 0;
    stream.onRenewed(() => renewed++);
    for (let h = 0; h < 72; h++) {
      await pass(HOUR);
      expect(browser.auth.valid(tab.sessions.token()!)).toBe('a');
      expect(stream.ready()).toBe(true);
    }
    // Every 19.2 h: at 80% of a day.
    expect(browser.auth.asks.slice(1).map((t) => Math.round(t / HOUR))).toEqual([19, 38, 58]);
    expect(renewed).toBe(3);
    expect(stream.authToken()).toBe(tab.sessions.token());
    expect(stream.connectionId()).toBe(connection);
    expect(closes).toEqual([]);
    expect(tab.renewal.ended()).toBe(false);
  });

  it('one tab asks for all of them', async () => {
    const tabs = [browser.tab(), browser.tab(), browser.tab()];
    for (const t of tabs) await t.start();
    const before = browser.auth.asks.length;
    await pass(20 * HOUR);
    expect(browser.auth.asks.length - before).toBe(1);
    expect(new Set(tabs.map((t) => t.sessions.token())).size).toBe(1);
    expect(claims(tabs[0]!.sessions.token()!).exp * 1000).toBeGreaterThan(START + 40 * HOUR);
  });

  it('keeps two identities apart and the selected one selected', async () => {
    const tab = browser.tab();
    await tab.start();
    browser.auth.cookie = 'b';
    tab.sessions.upsert(browser.auth.mint('b'), { userId: 'b', email: 'b@example.com', username: null, roles: {} }, { activate: false });
    const a = tab.sessions.token();
    await pass(20 * HOUR);
    expect(tab.sessions.active()?.id).toBe('a');
    expect(tab.sessions.token()).toBe(a); // the cookie is b's: a's token is not renewed
    const list = tab.sessions.state().sessions;
    expect(list.map((s) => [s.id, claims(s.token).sub])).toEqual([['a', 'a'], ['b', 'b']]);
    expect(list[1]!.expiresAt).toBeGreaterThan(START + 40 * HOUR);
    expect(tab.renewal.ended()).toBe(false);
    await pass(5 * HOUR);
    expect(tab.sessions.token()).toBeUndefined();
    expect(tab.renewal.ended()).toBe(true);
    tab.sso.switchTo('b');
    flush();
    expect(tab.renewal.ended()).toBe(false);
  });

  it('does not bring back a session signed out elsewhere', async () => {
    const tab = browser.tab();
    await tab.start();
    browser.auth.cookie = null; // signed out on another page of the ecosystem
    await pass(20 * HOUR);
    expect(tab.sessions.token()).toBeDefined(); // the token is still valid
    expect(tab.renewal.ended()).toBe(false);
    await pass(4 * HOUR + MIN);
    expect(tab.sessions.token()).toBeUndefined();
    expect(tab.renewal.ended()).toBe(true);
    browser.auth.cookie = 'c'; // and somebody else signed in there
    await pass(2 * HOUR);
    expect(tab.sessions.state().sessions.map((s) => s.id)).toEqual(['a']);
    expect(tab.renewal.ended()).toBe(true);
  });

  it('a sign-out during a renewal wins', async () => {
    const [one, two] = [browser.tab(), browser.tab()];
    await one!.start();
    await two!.start();
    await pass(19 * HOUR);
    browser.auth.slow = true;
    const asked = browser.auth.asks.length;
    await pass(30 * MIN);
    expect(browser.auth.asks.length).toBe(asked + 1); // a tab is asking
    const out = two!.sso.logout();
    await pass(1000);
    expect(browser.auth.cookie).toBe('a'); // it waits for the answer first
    browser.auth.release();
    await pass(100);
    await out;
    browser.auth.slow = false;
    await pass(3 * HOUR);
    expect(browser.auth.cookie).toBeNull();
    expect(one!.sessions.state().sessions).toEqual([]);
    expect(two!.sessions.state().sessions).toEqual([]);
  });

  it('a sign-out does not wait for a stuck renewal for long, and the late answer adds nothing', async () => {
    const tab = browser.tab();
    await tab.start();
    browser.auth.slow = true;
    await pass(19.5 * HOUR);
    const out = tab.sso.logout();
    await pass(3100);
    await out;
    expect(tab.sessions.state().sessions).toEqual([]);
    browser.auth.release();
    await pass(1000);
    expect(tab.sessions.state().sessions).toEqual([]);
  });

  it('a failed renewal is quiet and tried again after 1, 2, 4, 8 and then every 15 minutes', async () => {
    const tab = browser.tab();
    await tab.start();
    const tries: number[] = [];
    const real = tab.sso.renew;
    tab.sso.renew = () => {
      tries.push(Date.now());
      return real();
    };
    browser.auth.down = true;
    await pass(20 * HOUR + 10 * MIN);
    const gaps = tries.slice(1).map((t, i) => Math.round((t - tries[i]!) / MIN));
    expect(gaps).toEqual([1, 2, 4, 8, 15, 15]);
    expect(tab.renewal.ended()).toBe(false);
    browser.auth.down = false;
    await pass(15 * MIN);
    expect(tab.sessions.active()!.expiresAt).toBeGreaterThan(START + 44 * HOUR);
    expect(tab.storage.getItem(RENEWAL_KEY)).toBeNull();
  });

  it('after a long sleep it asks before saying that the sign-in has ended', async () => {
    const tab = browser.tab();
    await tab.start();
    vi.setSystemTime(START + 50 * HOUR); // the computer slept: no timer ran
    browser.auth.slow = true;
    window.dispatchEvent(new Event('focus'));
    await pass(10);
    expect(tab.sessions.token()).toBeUndefined();
    expect(tab.renewal.ended()).toBe(false);
    browser.auth.release();
    await pass(10);
    expect(browser.auth.valid(tab.sessions.token()!)).toBe('a');
    expect(tab.renewal.ended()).toBe(false);
  });

  it('asks again at once when the network is back', async () => {
    const tab = browser.tab();
    await tab.start();
    vi.setSystemTime(START + 50 * HOUR);
    browser.auth.down = true;
    window.dispatchEvent(new Event('focus'));
    await pass(10_000);
    expect(tab.renewal.ended()).toBe(false); // one failed try after a wake-up says nothing yet
    browser.auth.down = false;
    window.dispatchEvent(new Event('online'));
    await pass(10);
    expect(browser.auth.valid(tab.sessions.token()!)).toBe('a');
  });

  it('says that the sign-in has ended when the auth service stays out of reach', async () => {
    const tab = browser.tab();
    await tab.start();
    browser.auth.down = true;
    await pass(24 * HOUR);
    expect(tab.renewal.ended()).toBe(false);
    await pass(5 * MIN);
    expect(tab.renewal.ended()).toBe(true);
    browser.auth.down = false;
    await pass(15 * MIN);
    expect(tab.renewal.ended()).toBe(false);
    expect(tab.sessions.token()).toBeDefined();
  });

  it('asks nothing when nobody is signed in', async () => {
    browser.auth.cookie = null;
    const tab = browser.tab();
    await tab.start();
    await pass(3 * DAY);
    expect(browser.auth.asks.length).toBe(1);
    expect(tab.renewal.ended()).toBe(false);
  });
});
