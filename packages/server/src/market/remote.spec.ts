import { describe, expect, it } from 'vitest';
import type { StreamUpdate } from './provider';
import { createRemoteProvider, loadRemoteProviders, remoteProviderConfigSchema, type LoadDeps } from './remote';
import { book, candles, caps, tick, ticker } from './testing';

const inst = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;
const config = remoteProviderConfigSchema.parse({ id: 'stream', url: 'https://stream.example/', capabilities: caps({ exchanges: ['binance'] }) });

function fakeFetch(answers: Record<string, { status: number; body: unknown }>) {
  const seen: Array<{ url: string; auth: string | null }> = [];
  const fn = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url: url.pathname + url.search, auth: new Headers(init?.headers).get('authorization') });
    const answer = answers[url.pathname] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'x', retryable: false } } };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as unknown as typeof fetch;
  return { fn, seen };
}

describe('remote provider over HTTP', () => {
  it('asks /api/v2/market with the token and checks the answer against the contract', async () => {
    const { fn, seen } = fakeFetch({ '/api/v2/market/ticker': { status: 200, body: ticker(inst, 5) } });
    const p = createRemoteProvider(config, 'secret-token', { fetch: fn });
    expect((await p.ticker(inst)).last).toBe(5);
    expect(seen[0]).toEqual({ url: '/api/v2/market/ticker?exchange=binance&market=spot&symbol=BTC%2FUSDT', auth: 'Bearer secret-token' });
    expect(p.kind).toBe('remote');
  });

  it('an answer outside the contract is an upstream failure', async () => {
    const { fn } = fakeFetch({ '/api/v2/market/ticker': { status: 200, body: { last: 'five' } } });
    const p = createRemoteProvider(config, undefined, { fetch: fn });
    await expect(p.ticker(inst)).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE', provider: 'stream' } });
  });

  it('passes a contract error on with the provider, and NOT_FOUND info is null', async () => {
    const { fn } = fakeFetch({
      '/api/v2/market/orderbook': { status: 400, body: { error: { code: 'BAD_SYMBOL', message: 'no such pair', retryable: false } } },
    });
    const p = createRemoteProvider(config, undefined, { fetch: fn });
    await expect(p.orderBook(inst)).rejects.toMatchObject({ body: { code: 'BAD_SYMBOL', provider: 'stream' } });
    expect(await p.marketInfo(inst)).toBeNull();
    expect(await p.exchanges()).toEqual(['binance']);
  });
});

/** A WebSocket double: records what the provider sends, lets the test answer. */
class FakeWS {
  static last: FakeWS | null = null;
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeWS.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.closed = true;
  }
  serve(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

describe('remote provider stream', () => {
  it('subscribes, rebuilds the book from deltas and asks for a resync on a gap', async () => {
    const p = createRemoteProvider(config, 'tok', { WebSocket: FakeWS as unknown as typeof WebSocket });
    const abort = new AbortController();
    const got: StreamUpdate[] = [];
    const run = (async () => {
      for await (const u of p.stream!({ ...inst, type: 'orderbook' }, abort.signal)) got.push(u);
    })();
    await tick();
    const ws = FakeWS.last!;
    expect(ws.url).toBe('wss://stream.example/api/v2/stream');
    expect(ws.sent).toEqual([
      { op: 'auth', token: 'tok' },
      { op: 'subscribe', id: 'remote', channel: { ...inst, type: 'orderbook' } },
    ]);
    const topic = 'auto:binance:spot:BTC/USDT:orderbook:';
    ws.serve({ op: 'subscribed', id: 'remote', topic, provider: 'ccxt', transport: 'push', interval_ms: null });
    ws.serve({ op: 'book_snapshot', topic, seq: 4, data: book(inst, [[100, 1]], [[101, 1]]) });
    ws.serve({ op: 'book_delta', topic, data: { ...book(inst, [[100, 0], [99, 2]], []), seq: 5 } });
    ws.serve({ op: 'book_delta', topic, data: { ...book(inst, [[98, 1]], []), seq: 7 } });
    await tick();
    expect(got.map((u) => (u.type === 'orderbook' ? u.data.bids : null))).toEqual([[[100, 1]], [[99, 2]]]);
    expect(ws.sent.at(-1)).toEqual({ op: 'resync', topic });
    abort.abort();
    await run;
    expect(ws.closed).toBe(true);
  });

  it('a closed socket ends the stream with an upstream error', async () => {
    const p = createRemoteProvider(config, undefined, { WebSocket: FakeWS as unknown as typeof WebSocket });
    const it = p.stream!({ ...inst, type: 'ticker' }, new AbortController().signal)[Symbol.asyncIterator]();
    const next = it.next();
    await tick();
    FakeWS.last!.onclose?.();
    await expect(next).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE' } });
  });
});

describe('loadRemoteProviders', () => {
  const broker = (over: object = {}) => ({
    kind: 'stream',
    id: 'stream',
    url: 'tls://stream.example:4222',
    instruments: [
      { exchange: 'bybit', market: 'spot', symbols: ['BTC/USDT', 'ETH/USDT'] },
      { exchange: 'gate', market: 'spot', symbols: ['ETH/USDT'] },
    ],
    ...over,
  });
  const files: Record<string, string> = {
    '/cfg.json': JSON.stringify([{ id: 'stream', url: 'https://s.example', token_file: '/tok', capabilities: caps() }]),
    '/tok': '  abc \n',
    '/dup.json': JSON.stringify([
      { id: 'a', url: 'https://a.example', capabilities: caps() },
      { id: 'a', url: 'https://b.example', capabilities: caps() },
    ]),
    '/bad.json': JSON.stringify([{ id: 'Bad Id', url: 'ftp://x', capabilities: {} }]),
    '/broker.json': JSON.stringify([broker(), { id: 'other', url: 'https://o.example', capabilities: caps() }]),
    '/venue.json': JSON.stringify([broker({ instruments: [{ exchange: 'binance', market: 'spot', symbols: ['BTC/USDT'] }] })]),
    '/swap.json': JSON.stringify([broker({ instruments: [{ exchange: 'bybit', market: 'futures', symbols: ['BTC/USDT:USDT'] }] })]),
    '/leak.json': JSON.stringify([broker({ url: 'tls://key@stream.example:4222' })]),
    '/no-token.json': JSON.stringify([broker({ token_file: '/nowhere' })]),
  };
  const readFile = (path: string) => {
    if (!(path in files)) throw new Error('ENOENT');
    return files[path]!;
  };
  const load = (path: string | undefined, over: Partial<LoadDeps> = {}) =>
    loadRemoteProviders(
      { readFile, stream: { candles: async () => candles(inst, []) }, ...over },
      path === undefined ? {} : { PROFITMAKER_REMOTE_PROVIDERS: path },
    );

  it('none without the env var', () => {
    expect(load(undefined)).toEqual([]);
  });

  it('reads providers and their token files', async () => {
    const seen: string[] = [];
    const fetchFn = (async (_u: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('authorization') ?? '');
      return new Response(JSON.stringify(ticker(inst)));
    }) as unknown as typeof fetch;
    const [p] = load('/cfg.json', { fetch: fetchFn });
    expect(p!.priority).toBe(150);
    await p!.ticker(inst);
    expect(seen).toEqual(['Bearer abc']);
  });

  it('a Stream broker is a provider of live data only, next to the others', async () => {
    const [stream, other] = load('/broker.json');
    expect([stream!.id, stream!.priority, stream!.capabilities().exchanges]).toEqual(['stream', 50, ['bybit', 'gate']]);
    expect(stream!.capabilities().data.trades).toEqual({ fetch: false, stream: 'push' });
    expect(await stream!.symbols('gate', 'spot')).toEqual(['ETH/USDT']);
    expect(other!.capabilities().data.trades?.fetch).toBe(true);
  });

  it.each([
    ['/missing.json', /cannot read/],
    ['/dup.json', /duplicate id a/],
    ['/bad.json', /PROFITMAKER_REMOTE_PROVIDERS: /],
    ['/venue.json', /Stream carries bybit, gate/],
    ['/swap.json', /0\.instruments\.0\.market/],
    ['/leak.json', /tls:\/\/host:port/],
    ['/no-token.json', /cannot read the token file of stream/],
  ])('%s stops the start', (path, message) => {
    expect(() => load(path)).toThrow(message);
  });
});
