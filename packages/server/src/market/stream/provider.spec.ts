import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asTsUs, nowUs, type Candle, type Candles } from '@profitmaker/types/contract';
import type { CandlesRequest, StreamRequest, StreamUpdate } from '../provider';
import { createStreamProvider, streamProviderConfigSchema, type StreamTiming } from './provider';
import { FakeStream } from './testing';

const btc = { venue: 'bybit', market: 'spot', symbol: 'BTCUSDT' };
const inst = { exchange: 'bybit', market: 'spot', symbol: 'BTC/USDT' } as const;
const MIN = 60_000_000;
const timing: StreamTiming = {
  syncMs: 400,
  requestMs: 80,
  pauseMs: 20,
  graceMs: 300,
  idleMs: 80,
  lingerMs: 40,
  settleMs: 20,
  historyRetryMs: 30,
};

let edge: FakeStream;
let log: string[];
let stops: Array<() => Promise<void>>;

beforeEach(async () => {
  edge = await FakeStream.start();
  edge.setBook(btc, [['100', '1']], [['101', '2']], nowUs());
  log = [];
  stops = [];
});
afterEach(async () => {
  for (const stop of stops) await stop();
  await edge.stop();
});

const provider = (over: { token?: string; candles?: (req: CandlesRequest) => Promise<Candles>; timing?: Partial<StreamTiming> } = {}) =>
  createStreamProvider(
    streamProviderConfigSchema.parse({
      kind: 'stream',
      id: 'stream',
      url: edge.url,
      instruments: [{ exchange: 'bybit', market: 'spot', symbols: ['BTC/USDT', 'ETH/USDT'] }],
    }),
    over.token,
    {
      candles: over.candles ?? (async () => ({ ...inst, timeframe: '1m', ts_precision: 'ms', candles: [] })),
      timing: { ...timing, ...over.timing },
      log: (line) => log.push(line),
    },
  );

/** Read a stream in the background: what came so far, and how it ended. */
function read(p: ReturnType<typeof provider>, req: Partial<StreamRequest> & Pick<StreamRequest, 'type'>) {
  const abort = new AbortController();
  const got: StreamUpdate[] = [];
  const result: { error: unknown } = { error: null };
  const done = (async () => {
    try {
      for await (const update of p.stream!({ ...inst, ...req }, abort.signal)) got.push(update);
    } catch (error) {
      result.error = error;
    }
  })();
  const stop = async () => {
    abort.abort();
    await done;
  };
  stops.push(stop);
  return {
    got,
    stop,
    ended: async () => {
      await done;
      return result.error;
    },
    trades: () => got.flatMap((u) => (u.type === 'trades' ? u.data.trades : [])),
    book: () => got.flatMap((u) => (u.type === 'orderbook' ? [u.data] : [])).at(-1),
    candles: () => new Map(got.flatMap((u) => (u.type === 'candles' ? u.data.candles : [])).map((c) => [c.ts_us as number, c])),
  };
}

const until = (check: () => void) => expect.poll(() => {
  check();
  return true;
}, { timeout: 3_000, interval: 5 }).toBe(true);

describe('Stream provider', () => {
  it('only streams, and only what it was told about', async () => {
    const p = provider();
    expect(p.capabilities()).toMatchObject({ exchanges: ['bybit'], markets: ['spot'], trading: false });
    expect(await p.exchanges()).toEqual(['bybit']);
    await expect(p.trades(inst)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    expect(await read(p, { type: 'trades', symbol: 'XRP/USDT' }).ended()).toMatchObject({ body: { code: 'BAD_SYMBOL', provider: 'stream' } });
    expect(await read(p, { type: 'ticker' }).ended()).toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    expect(edge.connections).toBe(0);
  });

  it('trades: an empty update when the feed is up, then every print with the time of the exchange', async () => {
    const r = read(provider(), { type: 'trades' });
    await until(() => expect(r.got).toHaveLength(1));
    expect(r.got[0]).toMatchObject({ type: 'trades', data: { ...inst, trades: [] } });
    const at = Math.floor(nowUs() / 1000) * 1000;
    edge.trade(btc, 't1', '100.5', '0.01', at, 'sell');
    await until(() => expect(r.trades()).toEqual([{ id: 't1', ts_us: at, price: 100.5, amount: 0.01, side: 'sell' }]));
    expect(r.got.at(-1)).toMatchObject({ data: { ts_precision: 'ms' } });
  });

  it('readers share one connection and one subscription, which end after the last one', async () => {
    const p = provider();
    const [a, b] = [read(p, { type: 'trades' }), read(p, { type: 'trades' })];
    await until(() => expect([a.got.length, b.got.length]).toEqual([1, 1]));
    expect(edge.connections).toBe(1);
    expect(edge.subscriptions).toEqual(['md.v1.bybit.spot.BTCUSDT.trade']);
    await a.stop();
    edge.trade(btc, 't1', '1', '1', nowUs());
    await until(() => expect(b.trades()).toHaveLength(1));
    await b.stop();
    await until(() => expect(log.at(-1)).toMatch(/nobody reads it/));
    expect(edge.subscriptions).toEqual([]);
  });

  it('trades lost on the way are asked for again', async () => {
    const r = read(provider(), { type: 'trades' });
    await until(() => expect(r.got).toHaveLength(1));
    edge.trade(btc, 't1', '1', '1', nowUs());
    await until(() => expect(r.trades()).toHaveLength(1));
    edge.losing = true;
    edge.trade(btc, 't2', '2', '1', nowUs());
    edge.losing = false;
    edge.trade(btc, 't3', '3', '1', nowUs());
    await until(() => expect(new Set(r.trades().map((t) => t.id))).toEqual(new Set(['t1', 't2', 't3'])));
  });

  it('goes on over a lost connection and brings what was missed', async () => {
    const r = read(provider(), { type: 'trades' });
    await until(() => expect(r.got).toHaveLength(1));
    edge.trade(btc, 't1', '1', '1', nowUs());
    await until(() => expect(r.trades()).toHaveLength(1));
    edge.drop();
    edge.trade(btc, 't2', '2', '1', nowUs());
    await until(() => expect(r.trades().map((t) => t.id)).toContain('t2'));
    edge.trade(btc, 't3', '3', '1', nowUs());
    await until(() => expect(r.trades().map((t) => t.id)).toContain('t3'));
    expect(edge.connections).toBe(2);
  });

  it('the order book: whole at first, changed by deltas, whole again after a gap and a new run of the edge', async () => {
    const r = read(provider(), { type: 'orderbook' });
    await until(() => expect(r.book()).toMatchObject({ bids: [[100, 1]], asks: [[101, 2]] }));
    const at = nowUs();
    edge.delta(btc, [['100', '0'], ['99', '4']], [], at);
    await until(() => expect(r.book()).toMatchObject({ ts_us: at, bids: [[99, 4]], asks: [[101, 2]] }));
    edge.losing = true;
    edge.delta(btc, [['98', '7']], [], nowUs());
    edge.losing = false;
    edge.delta(btc, [], [['101', '3']], nowUs());
    await until(() => expect(r.book()).toMatchObject({ bids: [[99, 4], [98, 7]], asks: [[101, 3]] }));
    edge.restart('run-2');
    edge.setBook(btc, [['50', '1']], [], nowUs());
    edge.delta(btc, [['49', '1']], [], nowUs());
    await until(() => expect(r.book()).toMatchObject({ bids: [[50, 1], [49, 1]], asks: [] }));
  });

  it('a market the edge says nothing about fails, so another provider can serve it', async () => {
    const error = await read(provider(), { type: 'trades', symbol: 'ETH/USDT' }).ended();
    expect(error).toMatchObject({ body: { code: 'TIMEOUT', provider: 'stream' } });
  });

  it('a refused key is named as the reason, and never written out', async () => {
    edge.token = 'mk_live_good';
    const p = provider({ token: 'mk_live_wrong' });
    const error = await read(p, { type: 'trades' }).ended();
    expect(error).toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE', message: expect.stringMatching(/refused the server's key/) } });
    expect(JSON.stringify([error, log])).not.toContain('mk_live');
    const good = read(provider({ token: 'mk_live_good' }), { type: 'trades' });
    await until(() => expect(good.got).toHaveLength(1));
  });

  it('a market the key does not open is not supported', async () => {
    edge.denied.add('md.v1.bybit.spot.BTCUSDT.trade');
    expect(await read(provider(), { type: 'trades' }).ended()).toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
  });

  it('gives up when the broker stays away', async () => {
    const r = read(provider(), { type: 'trades' });
    await until(() => expect(r.got).toHaveLength(1));
    await edge.stop();
    expect(await r.ended()).toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE' } });
    edge = await FakeStream.start();
  });

  it('a silent market is fine while the edge answers, and a failure once it does not', async () => {
    const r = read(provider(), { type: 'trades' });
    await until(() => expect(r.got).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 300));
    let over = false;
    const ended = r.ended().finally(() => (over = true));
    expect(over).toBe(false);
    edge.answering = false;
    expect(await ended).toMatchObject({ body: { code: 'TIMEOUT' } });
  });
});

describe('Stream provider, candles', () => {
  const candle = (ts: number, [open, high, low, close]: [number, number, number, number], volume: number): Candle => ({ ts_us: asTsUs(ts), open, high, low, close, volume });

  it('the history of another provider, carried on by trades, read again after the close', async () => {
    // The open candle closes in a moment.
    const openUs = nowUs() - MIN + 250_000;
    const asked: CandlesRequest[] = [];
    let answer = [candle(openUs - MIN, [9, 10, 9, 10], 30), candle(openUs, [10, 10, 10, 10], 5)];
    const p = provider({
      candles: async (req) => {
        asked.push(req);
        return { ...inst, timeframe: '1m', ts_precision: 'ms', candles: answer };
      },
    });
    const r = read(p, { type: 'candles', timeframe: '1m' });
    await until(() => expect(r.candles().get(openUs)).toEqual(answer[1]));
    expect(asked[0]).toEqual({ ...inst, timeframe: '1m', limit: 3 });
    edge.trade(btc, 't1', '12', '2', nowUs());
    await until(() => expect(r.candles().get(openUs)).toEqual(candle(openUs, [10, 12, 10, 12], 7)));
    answer = [candle(openUs, [10, 13, 10, 12], 8)];
    await until(() => expect(r.candles().get(openUs)).toEqual(answer[0]));
    edge.trade(btc, 't2', '14', '1', openUs + MIN + 1);
    await until(() => expect(r.candles().get(openUs + MIN)).toEqual(candle(openUs + MIN, [14, 14, 14, 14], 1)));
  });

  it('reads the history again when the edge had lost its exchange', async () => {
    const openUs = nowUs() - 10_000_000;
    let volume = 1;
    const p = provider({ candles: async () => ({ ...inst, timeframe: '1m', ts_precision: 'ms', candles: [candle(openUs, [1, 1, 1, 1], volume)] }) });
    const r = read(p, { type: 'candles', timeframe: '1m' });
    await until(() => expect(r.candles().get(openUs)?.volume).toBe(1));
    volume = 9;
    edge.status(btc, 'reconnected', nowUs());
    await until(() => expect(r.candles().get(openUs)?.volume).toBe(9));
  });

  it('without a history there is nothing to show, so the stream fails with its reason', async () => {
    const p = provider({
      candles: async () => {
        throw new Error('no exchange');
      },
    });
    expect(await read(p, { type: 'candles', timeframe: '1m' }).ended()).toMatchObject({ message: 'no exchange' });
  });
});
