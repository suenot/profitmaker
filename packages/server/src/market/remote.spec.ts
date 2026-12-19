import { describe, expect, it } from 'vitest';
import type { StreamUpdate } from './provider';
import { createRemoteProvider, loadRemoteProviders, remoteProviderConfigSchema } from './remote';
import { book, caps, tick, ticker } from './testing';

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
  const files: Record<string, string> = {
    '/cfg.json': JSON.stringify([{ id: 'stream', url: 'https://s.example', token_file: '/tok', capabilities: caps() }]),
    '/tok': '  abc \n',
    '/dup.json': JSON.stringify([
      { id: 'a', url: 'https://a.example', capabilities: caps() },
      { id: 'a', url: 'https://b.example', capabilities: caps() },
    ]),
    '/bad.json': JSON.stringify([{ id: 'Bad Id', url: 'ftp://x', capabilities: {} }]),
  };
  const readFile = (path: string) => {
    if (!(path in files)) throw new Error('ENOENT');
    return files[path]!;
  };

  it('none without the env var', () => {
    expect(loadRemoteProviders({})).toEqual([]);
  });

  it('reads providers and their token files', async () => {
    const seen: string[] = [];
    const fetchFn = (async (_u: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('authorization') ?? '');
      return new Response(JSON.stringify(ticker(inst)));
    }) as unknown as typeof fetch;
    const [p] = loadRemoteProviders({ PROFITMAKER_REMOTE_PROVIDERS: '/cfg.json' }, { readFile, fetch: fetchFn });
    expect(p!.priority).toBe(150);
    await p!.ticker(inst);
    expect(seen).toEqual(['Bearer abc']);
  });

  it.each([
    ['/missing.json', /cannot read/],
    ['/dup.json', /duplicate id a/],
    ['/bad.json', /PROFITMAKER_REMOTE_PROVIDERS: /],
  ])('%s stops the start', (path, message) => {
    expect(() => loadRemoteProviders({ PROFITMAKER_REMOTE_PROVIDERS: path }, { readFile })).toThrow(message);
  });
});
