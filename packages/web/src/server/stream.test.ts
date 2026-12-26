import { afterEach, describe, expect, it, vi } from 'vitest';
import { flush } from 'solid-js';
import { FakeServer } from '../test/fakeServer';
import { createStream, streamUrlOf } from './stream';

const ORDER = { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.01 } as const;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let stops: Array<() => void> = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
  vi.useRealTimers();
});

function setup(token: () => string | undefined, extra: Partial<Parameters<typeof createStream>[0]> = {}) {
  const server = new FakeServer();
  const stream = createStream({ url: () => 'ws://127.0.0.1:3001/api/v2/stream', token, WebSocketImpl: server.WebSocket, tokenCheckMs: 10, ...extra });
  stops.push(() => stream.stop());
  return { server, stream };
}

describe('stream client', () => {
  it('derives the stream URL from the server URL', () => {
    expect(streamUrlOf('https://api.example.com/')).toBe('wss://api.example.com/api/v2/stream');
    expect(streamUrlOf('http://localhost:3001')).toBe('ws://localhost:3001/api/v2/stream');
  });

  it('signs in after hello and runs commands over the socket', async () => {
    const { server, stream } = setup(() => 'good');
    stream.start();
    await tick(5);
    flush();
    expect(stream.ready()).toBe(true);
    expect(stream.userId()).toBe('u1');
    expect(stream.connectionId()).toMatch(/^conn-/);
    server.dashboards.push({ id: 'd1', title: 'Main', description: null, is_default: true, layout: {}, created_ts_us: 1 as never, updated_ts_us: 1 as never });
    await expect(stream.command('dashboards.list', {})).resolves.toMatchObject({ dashboards: [{ id: 'd1' }] });
    await expect(stream.command('dashboards.get', { dashboard_id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(server.log.at(-1)).toEqual([stream.connectionId(), 'dashboards.get']);
  });

  it('stays public without a token and refuses commands', async () => {
    const { stream } = setup(() => undefined);
    stream.start();
    await tick(5);
    flush();
    expect(stream.state()).toBe('open');
    expect(stream.ready()).toBe(false);
    await expect(stream.command('dashboards.list', {})).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('comes back after 1, 2 and 4 s, then every 15 s, and counts the failures', async () => {
    vi.useFakeTimers();
    const { server, stream } = setup(() => 'good', { tokenCheckMs: 1_000_000 });
    const opened: number[] = [];
    const Real = server.WebSocket;
    let fail = false;
    const Wrapped = class {
      constructor(url: string) {
        opened.push(Date.now());
        if (fail) throw new Error('refused');
        return new (Real as unknown as new (u: string) => object)(url);
      }
    } as unknown as typeof WebSocket;
    const s2 = createStream({ url: () => 'wss://x/api/v2/stream', token: () => 'good', WebSocketImpl: Wrapped, tokenCheckMs: 1_000_000 });
    stops.push(() => s2.stop());
    stream.stop();
    s2.start();
    await vi.advanceTimersByTimeAsync(5);
    fail = true;
    server.dropAll();
    await vi.advanceTimersByTimeAsync(0);
    const t0 = Date.now();
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000 + 15_000 + 15_000);
    const gaps = opened.slice(1).map((t, i) => t - (i === 0 ? t0 : opened[i]!));
    expect(gaps).toEqual([1000, 2000, 4000, 15_000, 15_000]);
    expect(s2.failures()).toBe(6); // the drop and five failed attempts
    fail = false;
    await vi.advanceTimersByTimeAsync(15_000 + 5);
    expect(s2.failures()).toBe(0);
    expect(s2.ready()).toBe(true);
    // An open socket has nothing to retry.
    const sockets = opened.length;
    s2.retryNow();
    await vi.advanceTimersByTimeAsync(5);
    expect(opened).toHaveLength(sockets);
  });

  it('waits for another token after the server refuses one, and reconnects on a token change', async () => {
    let token = 'bad';
    const { server, stream } = setup(() => token);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stream.start();
    await tick(30);
    flush();
    expect(stream.state()).toBe('closed');
    const attempts = server.seq;
    await tick(40);
    expect(server.seq).toBe(attempts); // no retry with the same token
    token = 'good';
    await tick(30);
    flush();
    expect(stream.ready()).toBe(true);
    const before = stream.connectionId();
    token = 'good-but-another';
    await tick(30);
    flush();
    expect(stream.connectionId()).not.toBe(before);
    warn.mockRestore();
  });

  it('looks at the token at once when asked, and never before the start', async () => {
    let token: string | undefined;
    const { stream } = setup(() => token, { tokenCheckMs: 1_000_000 });
    token = 'good';
    stream.checkToken();
    await tick(5);
    expect(stream.state()).toBe('idle');
    token = undefined;
    stream.start();
    await tick(5);
    flush();
    expect(stream.userId()).toBeNull();
    token = 'good';
    stream.checkToken();
    await tick(5);
    flush();
    expect(stream.ready()).toBe(true);
  });

  it('hands a renewed token of the same user over the open socket: nothing in flight is lost', async () => {
    let token = 'good';
    const { server, stream } = setup(() => token, { sameUser: (a, b) => a.slice(0, 4) === b.slice(0, 4) });
    server.tokens = { good: 'u1', 'good-2': 'u1' };
    let signedIn = 0;
    let renewed = 0;
    stream.on('authenticated', () => signedIn++);
    stream.onRenewed(() => renewed++);
    stream.start();
    await tick(5);
    const before = stream.connectionId();
    server.hold.add('dashboards.list');
    const inFlight = stream.command('dashboards.list', {});
    token = 'good-2';
    await tick(30);
    server.release();
    await expect(inFlight).resolves.toMatchObject({ dashboards: [] });
    flush();
    expect(server.auths).toEqual(['good', 'good-2']);
    expect(stream.connectionId()).toBe(before);
    expect(stream.authToken()).toBe('good-2');
    expect([signedIn, renewed]).toEqual([1, 1]); // no second load of the workspace
  });

  it('keeps its sign-in when the server does not take the renewed token', async () => {
    let token = 'good';
    const { server, stream } = setup(() => token, { sameUser: () => true });
    stream.start();
    await tick(5);
    const before = stream.connectionId();
    token = 'good-unknown';
    await tick(50);
    flush();
    expect(stream.connectionId()).toBe(before);
    expect(stream.ready()).toBe(true);
    expect(stream.authToken()).toBe('good');
    expect(server.auths).toEqual(['good']);
  });

  it('opens a new socket where the server takes one sign-in per socket (before contract 1.18.0)', async () => {
    let token = 'good';
    const { server, stream } = setup(() => token, { sameUser: () => true });
    server.tokens = { good: 'u1', 'good-2': 'u1' };
    server.oneSignIn = true;
    stream.start();
    await tick(5);
    const before = stream.connectionId();
    token = 'good-2';
    await tick(40);
    flush();
    expect(stream.connectionId()).not.toBe(before);
    expect(stream.ready()).toBe(true);
    expect(stream.authToken()).toBe('good-2');
  });

  it('tries a refused token again after retarget (the server changed)', async () => {
    const { server, stream } = setup(() => 'bad');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stream.start();
    await tick(30);
    flush();
    expect(stream.state()).toBe('closed');
    const attempts = server.seq;
    stream.retarget();
    await tick(30);
    expect(server.seq).toBeGreaterThan(attempts);
    warn.mockRestore();
  });

  it('does not send the token over plain ws to another host', async () => {
    const { server, stream } = setup(() => 'good', { url: () => 'ws://10.0.0.5:3001/api/v2/stream' });
    stream.start();
    await tick(10);
    flush();
    expect(stream.state()).toBe('open');
    expect(stream.ready()).toBe(false);
    expect([...server.sockets][0]?.userId).toBeNull();
  });

  it('fails the commands in flight when the socket drops', async () => {
    const { server, stream } = setup(() => 'good');
    stream.start();
    await tick(5);
    server.mute = true; // the command gets no answer
    const p = stream.command('dashboards.list', {});
    server.dropAll();
    await expect(p).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('says an order may have been placed when its answer never came, and only then (#348)', async () => {
    const { server, stream } = setup(() => 'good', { commandTimeoutMs: 20 });
    // Not sent yet: nothing can have been placed.
    await expect(stream.command('orders.place', ORDER)).rejects.toMatchObject({ code: 'NETWORK', outcomeUnknown: false });
    stream.start();
    await tick(5);
    server.mute = true;
    await expect(stream.command('orders.place', ORDER)).rejects.toMatchObject({ code: 'TIMEOUT', retryable: false, outcomeUnknown: true, message: expect.stringContaining('check the open orders and positions') });
    await expect(stream.command('orders.cancel', { account_id: 'a1', exchange: 'binance', symbol: 'BTC/USDT', order_id: 'o1' })).rejects.toMatchObject({ code: 'TIMEOUT', retryable: true, outcomeUnknown: false });
    const p = stream.command('orders.place', ORDER);
    server.dropAll();
    await expect(p).rejects.toMatchObject({ code: 'NETWORK', retryable: false, outcomeUnknown: true });
  });
});
