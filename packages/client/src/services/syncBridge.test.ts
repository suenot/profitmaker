// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

class FakeSocket {
  handlers: Record<string, Handler[]> = {};
  ioHandlers: Record<string, Handler[]> = {};
  emitted: Array<[string, unknown]> = [];
  connected = false;
  connectCalls = 0;
  io = { on: (ev: string, fn: Handler) => { (this.ioHandlers[ev] ??= []).push(fn); } };
  on(ev: string, fn: Handler) { (this.handlers[ev] ??= []).push(fn); return this; }
  emit(ev: string, data?: unknown) { this.emitted.push([ev, data]); return this; }
  connect() { this.connectCalls++; this.open(); return this; }
  open() { this.connected = true; this.fire('connect'); }
  fire(ev: string, ...args: unknown[]) { for (const fn of this.handlers[ev] ?? []) fn(...args); }
  authTokens() { return this.emitted.filter(([ev]) => ev === 'authenticate').map(([, d]) => (d as { token?: string }).token); }
}

const h = vi.hoisted(() => ({ token: 'jwt-day-1' as string | undefined, socket: null as unknown }));

vi.mock('socket.io-client', () => ({
  io: () => {
    h.socket = new FakeSocket();
    return h.socket;
  },
}));
vi.mock('@/services/ssoClient', () => ({ getSsoToken: () => h.token }));
vi.mock('@/modules/api', () => ({ resolveServerBase: () => 'http://localhost:3001', resolveServerToken: () => undefined }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('syncBridge socket auth (#82)', () => {
  it('re-authenticates every connect with the current token and recovers after auth_error', async () => {
    const { start, AUTH_RETRY_MS } = await import('./syncBridge');
    start();
    const s = h.socket as FakeSocket;

    s.open();
    expect(s.authTokens()).toEqual(['jwt-day-1']);

    // Overnight the JWT is refreshed; a network blip reconnects the socket.
    h.token = 'jwt-day-2';
    s.connected = false;
    s.fire('disconnect');
    s.open();
    expect(s.authTokens()).toEqual(['jwt-day-1', 'jwt-day-2']);

    // The server rejects the token and drops the socket.
    s.fire('auth_error', { error: 'Invalid token' });
    s.connected = false;
    vi.advanceTimersByTime(AUTH_RETRY_MS * 3);
    expect(s.connectCalls).toBe(0); // same token: no pointless retries

    h.token = 'jwt-after-login';
    vi.advanceTimersByTime(AUTH_RETRY_MS);
    expect(s.connectCalls).toBe(1);
    expect(s.authTokens().at(-1)).toBe('jwt-after-login');

    vi.advanceTimersByTime(AUTH_RETRY_MS * 3);
    expect(s.connectCalls).toBe(1); // the retry stops once it fired
  });
});

describe('syncBridge cleared fields (#205)', () => {
  it('sends a cleared nullable field as null and leaves other keys alone', async () => {
    vi.resetModules();
    const { start, sync } = await import('./syncBridge');
    start();
    const s = h.socket as FakeSocket;
    s.open();
    s.fire('authenticated'); // online; the hydrate it starts fails on the 503 stub

    sync.groupUpdated('g1', { tradingPair: undefined, account: undefined, exchange: 'binance', name: undefined });
    sync.widgetUpdated('w1', { userTitle: undefined, groupId: undefined, isMinimized: undefined });

    const bodyFor = (path: string) => {
      const call = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith(path) && init?.method === 'PUT');
      return call ? JSON.parse(String(call[1]?.body)) : undefined;
    };
    expect(bodyFor('/api/groups/g1')).toEqual({ tradingPair: null, account: null, exchange: 'binance' });
    expect(bodyFor('/api/widgets/w1')).toEqual({ userTitle: null, groupId: null });
  });

  it('resends the rest of a patch when an older server refuses null', async () => {
    vi.resetModules();
    const { start, sync } = await import('./syncBridge');
    start();
    const s = h.socket as FakeSocket;
    s.open();
    s.fire('authenticated');
    const puts: Array<Record<string, unknown>> = [];
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'PUT') return new Response('{}', { status: 503 });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      puts.push(body);
      // A 3.14 server: its validator refuses a null
      return new Response('{}', { status: Object.values(body).includes(null) ? 422 : 200 });
    });

    sync.groupUpdated('g1', { account: undefined, exchange: 'okx', market: 'spot', tradingPair: 'ETH/USDT' });

    await vi.waitFor(() => expect(puts).toHaveLength(2));
    expect(puts).toEqual([
      { account: null, exchange: 'okx', market: 'spot', tradingPair: 'ETH/USDT' },
      { exchange: 'okx', market: 'spot', tradingPair: 'ETH/USDT' },
    ]);
  });

  it('does not resend an empty patch when an older server refuses null', async () => {
    vi.resetModules();
    const { start, sync } = await import('./syncBridge');
    start();
    const s = h.socket as FakeSocket;
    s.open();
    s.fire('authenticated');
    const puts: Array<Record<string, unknown>> = [];
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'PUT') return new Response('{}', { status: 503 });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      puts.push(body);
      return new Response('{}', { status: Object.values(body).includes(null) ? 422 : 200 });
    });
    const warn = vi.mocked(console.warn);

    sync.widgetUpdated('w1', { userTitle: undefined });

    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('refused cleared fields (userTitle)')));
    // The retry would have called fetch before that warning returned.
    expect(puts).toEqual([{ userTitle: null }]);
  });

  it('sends a later edit of the same group only after the earlier patch and its resend', async () => {
    vi.resetModules();
    const { start, sync } = await import('./syncBridge');
    start();
    const s = h.socket as FakeSocket;
    s.open();
    s.fire('authenticated');
    const puts: Array<Record<string, unknown>> = [];
    let answerFirst!: () => void;
    const firstAnswered = new Promise<void>((resolve) => { answerFirst = resolve; });
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'PUT') return new Response('{}', { status: 503 });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      puts.push(body);
      if (puts.length === 1) await firstAnswered; // a slow 3.14 server
      return new Response('{}', { status: Object.values(body).includes(null) ? 422 : 200 });
    });

    sync.groupUpdated('g1', { account: undefined, exchange: 'okx', market: 'spot', tradingPair: 'ETH/USDT' });
    sync.groupUpdated('g1', { account: 'acc-2', exchange: 'bybit', market: 'futures', tradingPair: 'BTC/USDT:USDT' });
    await vi.advanceTimersByTimeAsync(50);
    expect(puts).toHaveLength(1); // the later edit waits for the first answer

    answerFirst();
    await vi.waitFor(() => expect(puts).toHaveLength(3));
    expect(puts).toEqual([
      { account: null, exchange: 'okx', market: 'spot', tradingPair: 'ETH/USDT' },
      { exchange: 'okx', market: 'spot', tradingPair: 'ETH/USDT' },
      { account: 'acc-2', exchange: 'bybit', market: 'futures', tradingPair: 'BTC/USDT:USDT' },
    ]);
  });
});
