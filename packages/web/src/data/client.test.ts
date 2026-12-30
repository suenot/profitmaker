import { afterEach, describe, expect, it, vi } from 'vitest';
import { flush } from 'solid-js';
import type { Candle, Footprint, FootprintBar, Order, Trade } from '@profitmaker/types/contract';
import { createStream } from '../server/stream';
import { DEFAULT_FETCH, type FetchSettings } from '../state/connection';
import { FakeServer } from '../test/fakeServer';
import { CATCH_UP_DELAYS_MS, createDataClient, FILL_READ_MS, HISTORY_RETRY_MS, TRADING_POLL_MS } from './client';
import { BookSide, FootprintBars, mergeCandles, TradeRing } from './structures';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let stops: Array<() => void> = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
  vi.unstubAllGlobals();
});

const TS = 1_766_000_000_000_000;
const inst = { exchange: 'binance', market: 'spot' as const, symbol: 'BTC/USDT' };
const trade = (id: string, price = 100): Trade => ({ id, ts_us: (TS + Number(id.replace(/\D/g, '') || 0)) as never, price, amount: 1, side: 'buy' });

const fpBar = (minute: number, levels: Array<[number, number, number]>, trades = levels.length): FootprintBar =>
  ({ ts_us: TS + minute * 60_000_000, open: 100, high: 101, low: 100, close: 101, trades, levels }) as FootprintBar;
const footprint = (bars: FootprintBar[], more: Partial<Footprint> = {}): Footprint =>
  ({ ...inst, timeframe: '1m', ts_precision: 'ms', price_step: 1, since_us: TS, bars, ...more }) as Footprint;

function restStub() {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    const base = { ...inst, ts_precision: 'ms' };
    if (u.pathname.endsWith('/candles')) return Response.json({ ...base, timeframe: '1m', candles: [{ ts_us: TS, open: 1, high: 2, low: 1, close: 2, volume: 3 }] });
    if (u.pathname.endsWith('/trades')) return Response.json({ ...base, trades: [trade('r1'), trade('r2')] });
    if (u.pathname.endsWith('/orderbook')) return Response.json({ ...base, ts_us: TS, bids: [[99, 1]], asks: [[101, 2]] });
    if (u.pathname.endsWith('/ticker')) return Response.json({ ...base, ts_us: TS, bid: 99, ask: 101, last: 100 });
    if (u.pathname.endsWith('/footprint')) return Response.json(footprint([fpBar(0, [[100, 1, 2]])]));
    if (u.pathname.endsWith('/balances')) return Response.json({ account_id: 'a1', exchange: 'binance', ts_us: TS, ts_precision: 'ms', balances: [{ asset: 'USDT', free: 10, used: 0, total: 10 }] });
    if (u.pathname.endsWith('/orders')) return Response.json({ account_id: 'a1', orders: [{ id: `o${calls.length}` }] });
    if (u.pathname.endsWith('/positions')) return Response.json({ account_id: 'a1', positions: [] });
    return Response.json({ error: { code: 'NOT_FOUND', message: 'no', retryable: false } }, { status: 404 });
  });
  return calls;
}

function setup(fetch: Partial<FetchSettings> = {}, token: () => string | undefined = () => 'good', retry: { slowRetryMs?: number } = {}) {
  const server = new FakeServer();
  const stream = createStream({ url: () => 'wss://x/api/v2/stream', token: () => 'good', WebSocketImpl: server.WebSocket, tokenCheckMs: 1_000_000, retryMs: [5, 5, 5], slowRetryMs: 50, ...retry });
  const frames: Array<() => void> = [];
  const settings: FetchSettings = { ...structuredClone(DEFAULT_FETCH), ...fetch };
  const data = createDataClient({
    stream,
    target: { baseUrl: () => 'https://server.test', token },
    fetchSettings: () => settings,
    frame: (fn) => void frames.push(fn),
  });
  let renewed = () => undefined as void;
  const onRenewed = stream.onRenewed;
  stream.onRenewed = (fn) => ((renewed = fn), onRenewed(fn));
  data.start();
  stops.push(() => { data.stop(); stream.stop(); });
  const runFrame = () => {
    for (const f of frames.splice(0)) f();
    flush();
  };
  return { server, stream, data, settings, runFrame, frames, renewed: () => renewed() };
}

describe('data structures', () => {
  it('keeps book sides sorted and changes them in place', () => {
    const bids = new BookSide(true);
    bids.replace([[99, 1], [101, 2], [100, 0], [98, 3]]);
    expect(bids.levels).toEqual([[101, 2], [99, 1], [98, 3]]);
    bids.set(100, 5);
    bids.set(101, 0);
    bids.set(98, 4);
    expect(bids.levels).toEqual([[100, 5], [99, 1], [98, 4]]);
    const asks = new BookSide(false);
    asks.replace([[102, 1], [101, 1]]);
    asks.set(101.5, 2);
    expect(asks.snapshot(2)).toEqual([[101, 1], [101.5, 2]]);
  });

  it('keeps the newest trades once each and merges candles by open time', () => {
    const ring = new TradeRing(3);
    ring.push([trade('t1'), trade('t2'), trade('t1')]);
    ring.push([trade('t3'), trade('t4')]);
    expect(ring.toArray().map((t) => t.id)).toEqual(['t2', 't3', 't4']);
    // History answered after live prints goes in by time, and never pushes the newer prints out.
    const late = new TradeRing(4);
    late.push([trade('t10'), trade('t11'), trade('t12')]);
    expect(late.push([trade('t1'), trade('t2'), trade('t3'), trade('t4'), trade('t5')])).toBe(1);
    expect(late.toArray().map((t) => t.id)).toEqual(['t5', 't10', 't11', 't12']);
    const roomy = new TradeRing(6);
    roomy.push([trade('t10'), trade('t11')]);
    expect(roomy.push([trade('t1'), trade('t2'), trade('t3')])).toBe(3);
    expect(roomy.toArray().map((t) => t.id)).toEqual(['t1', 't2', 't3', 't10', 't11']);
    roomy.push([trade('t12')]);
    expect(roomy.last()?.id).toBe('t12');
    const c = (t: number, close: number) => ({ ts_us: t as never, open: 1, high: 1, low: 1, close, volume: 1 });
    const list = [c(1, 1), c(3, 3)];
    mergeCandles(list, [c(3, 30), c(2, 2), c(4, 4)], 3);
    expect(list.map((x) => [x.ts_us, x.close])).toEqual([[2, 2], [3, 30], [4, 4]]);
  });

  it('puts changed footprint levels in place of the old ones and keeps the newest bars', () => {
    const f = new FootprintBars(2);
    expect(f.snapshot()).toBeNull();
    f.replace(footprint([fpBar(0, [[100, 1, 2], [101, 0, 1]])]));
    const first = f.snapshot()!;
    f.apply(footprint([fpBar(0, [[101, 0, 3], [102, 1, 0]], 5), fpBar(1, [[102, 0, 1]])]));
    expect(f.snapshot()!.bars).toMatchObject([{ trades: 5, levels: [[100, 1, 2], [101, 0, 3], [102, 1, 0]] }, { levels: [[102, 0, 1]] }]);
    expect(first.bars[0]!.levels).toEqual([[100, 1, 2], [101, 0, 1]]); // a copy handed out stays as it was
    f.apply(footprint([fpBar(2, [[103, 1, 0]])], { since_us: (TS + 1) as never }));
    expect(f.snapshot()!.bars.map((b) => (b.ts_us - TS) / 60_000_000)).toEqual([1, 2]);
    expect(f.snapshot()!.since_us).toBe(TS + 1);
    // The server moved to a coarser grid: nothing of the old one stays.
    f.replace(footprint([fpBar(2, [[100, 1, 1]])], { price_step: 10 }));
    expect(f.snapshot()).toMatchObject({ price_step: 10, bars: [{ levels: [[100, 1, 1]] }] });
    expect(f.snapshot()!.bars).toHaveLength(1);
  });
});

describe('data client', () => {
  it('subscribes once per key and unsubscribes when the last reader leaves', async () => {
    restStub();
    const { server, stream, data } = setup();
    stream.start();
    await tick(10);
    const a = data.market({ ...inst, type: 'orderbook' });
    const b = data.market({ ...inst, type: 'orderbook' });
    await tick(5);
    flush();
    expect(server.subscribes).toEqual(['auto:binance:spot:BTC/USDT:orderbook:']);
    expect(a.status()).toBe('live');
    expect(a.provider()).toBe('demo');
    a.release();
    a.release();
    await tick(5);
    expect(server.unsubscribes).toEqual([]);
    b.release();
    await tick(5);
    expect(server.unsubscribes).toEqual(['auto:binance:spot:BTC/USDT:orderbook:']);
  });

  it('applies book deltas in place, once per frame, and resyncs after a gap', async () => {
    restStub();
    const { server, stream, data, runFrame, frames } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'orderbook' });
    await tick(5);
    const topic = server.subscribes[0]!;
    server.push({ op: 'book_snapshot', topic, seq: 1, data: { ...inst, ts_us: TS as never, ts_precision: 'ms', bids: [[100, 1], [99, 2]], asks: [[101, 1]] } });
    for (let s = 2; s <= 6; s++) server.push({ op: 'book_delta', topic, data: { ...inst, ts_us: (TS + s) as never, ts_precision: 'ms', seq: s, bids: [[100, s]], asks: [] } });
    server.push({ op: 'book_delta', topic, data: { ...inst, ts_us: TS as never, ts_precision: 'ms', seq: 7, bids: [[99, 0]], asks: [[100.5, 3]] } });
    await tick(5);
    expect(frames).toHaveLength(1); // seven messages, one frame
    const before = h.version();
    runFrame();
    expect(h.version()).toBe(before + 1);
    expect(h.book()).toMatchObject({ bids: [[100, 6]], asks: [[100.5, 3], [101, 1]] });
    expect(h.book()).toBe(h.book()); // one copy per version

    server.push({ op: 'book_delta', topic, data: { ...inst, ts_us: TS as never, ts_precision: 'ms', seq: 9, bids: [[1, 1]], asks: [] } });
    server.push({ op: 'book_delta', topic, data: { ...inst, ts_us: TS as never, ts_precision: 'ms', seq: 10, bids: [[2, 1]], asks: [] } });
    await tick(5);
    expect(server.resyncs).toEqual([topic]);
    server.push({ op: 'book_snapshot', topic, seq: 20, data: { ...inst, ts_us: TS as never, ts_precision: 'ms', bids: [[90, 1]], asks: [[91, 1]] } });
    server.push({ op: 'book_delta', topic, data: { ...inst, ts_us: TS as never, ts_precision: 'ms', seq: 21, bids: [[90, 2]], asks: [] } });
    await tick(5);
    runFrame();
    expect(h.book()).toMatchObject({ bids: [[90, 2]], asks: [[91, 1]] });
    h.release();
  });

  it('keeps a footprint from its snapshot and updates, and resyncs after a gap', async () => {
    const calls = restStub();
    const { server, stream, data, runFrame, frames } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'footprint', timeframe: '15s' });
    await tick(5);
    const topic = server.subscribes[0]!;
    expect(topic).toBe('auto:binance:spot:BTC/USDT:footprint:15s');
    expect(h.footprint()).toBeNull();
    server.push({ op: 'footprint', topic, seq: 1, snapshot: true, data: footprint([fpBar(0, [[100, 1, 0]])]) });
    server.push({ op: 'footprint', topic, seq: 2, snapshot: false, data: footprint([fpBar(0, [[100, 1, 4]], 2), fpBar(1, [[101, 2, 0]])]) });
    await tick(5);
    expect(frames).toHaveLength(1);
    runFrame();
    expect(h.footprint()!.bars.map((b) => b.levels)).toEqual([[[100, 1, 4]], [[101, 2, 0]]]);
    expect(h.footprint()).toBe(h.footprint()); // one copy per version

    server.push({ op: 'footprint', topic, seq: 4, snapshot: false, data: footprint([fpBar(1, [[1, 1, 1]])]) });
    server.push({ op: 'footprint', topic, seq: 5, snapshot: false, data: footprint([fpBar(1, [[2, 1, 1]])]) });
    await tick(5);
    expect(server.resyncs).toEqual([topic]);
    server.push({ op: 'footprint', topic, seq: 5, snapshot: true, data: footprint([fpBar(1, [[101, 9, 9]])]) });
    await tick(5);
    runFrame();
    expect(h.footprint()!.bars.map((b) => b.levels)).toEqual([[[101, 9, 9]]]);
    // Nothing is read over REST: the server sends the bars it has kept.
    expect(calls.filter((x) => x.startsWith('/api/v2/market/'))).toEqual([]);
    h.release();
  });

  it('reads a footprint over REST when the settings say so', async () => {
    const calls = restStub();
    const { stream, data, runFrame } = setup({ method: 'rest' });
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'footprint', timeframe: '5m' });
    await tick(10);
    runFrame();
    expect(calls[0]).toContain('/api/v2/market/footprint?');
    expect(calls[0]).toContain('timeframe=5m');
    expect(calls[0]).toContain('limit=60');
    expect(h.footprint()!.bars).toHaveLength(1);
    h.release();
  });

  it('says that the server is too old for a footprint, until it is updated', async () => {
    restStub();
    const { server, stream, data } = setup();
    server.contract = '1.18.0';
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'footprint', timeframe: '1m' });
    await tick(5);
    flush();
    expect(server.subscribes).toEqual([]);
    expect(h.status()).toBe('error');
    expect(h.error()).toMatchObject({ code: 'NOT_SUPPORTED', message: expect.stringContaining('Update the server') });
    server.contract = '1.19.0';
    server.dropAll();
    await tick(60);
    flush();
    expect(server.subscribes).toEqual(['auto:binance:spot:BTC/USDT:footprint:1m']);
    expect(h.status()).toBe('live');
    expect(h.error()).toBeNull();
    h.release();
  });

  it('loads trade and candle history over REST, then adds what the stream sends', async () => {
    const calls = restStub();
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const t = data.market({ ...inst, type: 'trades' });
    const c = data.market({ ...inst, type: 'candles', timeframe: '5m' });
    await tick(10);
    expect(calls.some((x) => x.startsWith('/api/v2/market/trades') && x.includes('limit=500'))).toBe(true);
    expect(calls.some((x) => x.startsWith('/api/v2/market/candles') && x.includes('timeframe=5m') && x.includes('limit=500'))).toBe(true);
    const tradesTopic = server.subscribes.find((s) => s.endsWith(':trades:'))!;
    const candlesTopic = server.subscribes.find((s) => s.endsWith(':candles:5m'))!;
    server.push({ op: 'trades', topic: tradesTopic, data: { ...inst, ts_precision: 'ms', trades: [trade('r2'), trade('s3')] } });
    server.push({ op: 'candles', topic: candlesTopic, data: { ...inst, timeframe: '5m', ts_precision: 'ms', candles: [{ ts_us: TS as never, open: 1, high: 5, low: 1, close: 4, volume: 9 }] } });
    await tick(5);
    runFrame();
    expect(t.trades().map((x) => x.id)).toEqual(['r1', 'r2', 's3']);
    expect(c.candles()).toEqual([{ ts_us: TS, open: 1, high: 5, low: 1, close: 4, volume: 9 }]);
    t.release();
    c.release();
  });

  /** REST answers with what `rest` holds at the time; the calls are listed. */
  function restOf(rest: { trades?: Trade[]; candles?: Candle[] }) {
    const calls: URL[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      calls.push(u);
      const base = { ...inst, ts_precision: 'ms' };
      const limit = Number(u.searchParams.get('limit'));
      if (u.pathname.endsWith('/trades')) return Response.json({ ...base, trades: rest.trades!.slice(-limit) });
      const since = Number(u.searchParams.get('since_us') ?? 0);
      const from = rest.candles!.filter((c) => c.ts_us >= since);
      return Response.json({ ...base, timeframe: '1m', candles: since ? from.slice(0, limit) : from.slice(-limit) });
    });
    return calls;
  }
  const prints = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => trade(`t${from + i}`));
  const ids = (list: readonly Trade[]) => list.map((t) => Number(t.id.slice(1)));

  it('reads what traded while the stream was away, each trade once', async () => {
    const rest = { trades: prints(1, 3) };
    const calls = restOf(rest);
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'trades' });
    await tick(10);
    const topic = server.subscribes.find((s) => s.endsWith(':trades:'))!;
    const live = (list: Trade[]) => server.push({ op: 'trades', topic, data: { ...inst, ts_precision: 'ms', trades: list } });
    live(prints(3, 4));
    await tick(5);
    // The socket closes, three trades go by, and the next one comes over the new socket.
    server.dropAll();
    rest.trades = prints(1, 7);
    await tick(60);
    live(prints(8, 8));
    await tick(5);
    rest.trades = prints(1, 8);
    runFrame();
    expect(ids(h.trades())).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(h.tradeGaps()).toEqual([]);
    expect(calls.map((u) => u.searchParams.get('limit'))).toEqual(['500', '1000']);
    h.release();
  });

  it('reads again when the answer is behind the first trade after the pause', async () => {
    const rest = { trades: prints(1, 3) };
    const calls = restOf(rest);
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'trades' });
    await tick(10);
    const topic = server.subscribes.find((s) => s.endsWith(':trades:'))!;
    const live = (list: Trade[]) => server.push({ op: 'trades', topic, data: { ...inst, ts_precision: 'ms', trades: list } });
    live(prints(3, 4));
    await tick(5);
    server.dropAll();
    await tick(60);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      live(prints(8, 8));
      rest.trades = prints(1, 6);
      await vi.advanceTimersByTimeAsync(CATCH_UP_DELAYS_MS[0]! + 100);
      runFrame();
      expect(ids(h.trades())).toEqual([1, 2, 3, 4, 5, 6, 8]);
      rest.trades = prints(1, 9);
      await vi.advanceTimersByTimeAsync(CATCH_UP_DELAYS_MS[1]! + 100);
      runFrame();
      expect(ids(h.trades())).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      // Everything is there: no more reads.
      const made = calls.length;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toHaveLength(made);
      expect(h.tradeGaps()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
    h.release();
  });

  it('marks a pause no answer reaches to the end of, and stops asking', async () => {
    const rest = { trades: prints(1, 3) };
    const calls = restOf(rest);
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'trades' });
    await tick(10);
    const topic = server.subscribes.find((s) => s.endsWith(':trades:'))!;
    const live = (list: Trade[]) => server.push({ op: 'trades', topic, data: { ...inst, ts_precision: 'ms', trades: list } });
    live(prints(3, 4));
    await tick(5);
    server.dropAll();
    await tick(60);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      live(prints(8, 8));
      await vi.advanceTimersByTimeAsync(120_000);
      runFrame();
      expect(h.tradeGaps()).toEqual([{ from_us: TS + 4, to_us: TS + 8 }]);
      const made = calls.length;
      expect(made).toBeLessThanOrEqual(3 + CATCH_UP_DELAYS_MS.length);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toHaveLength(made);
    } finally {
      vi.useRealTimers();
    }
    h.release();
  });

  it('marks what a page of trades does not reach back to', async () => {
    const rest = { trades: prints(1, 3) };
    restOf(rest);
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'trades' });
    await tick(10);
    const topic = server.subscribes.find((s) => s.endsWith(':trades:'))!;
    server.dropAll();
    rest.trades = prints(50, 60);
    await tick(60);
    server.push({ op: 'trades', topic, data: { ...inst, ts_precision: 'ms', trades: prints(60, 61) } });
    await tick(5);
    runFrame();
    expect(ids(h.trades())).toEqual([1, 2, 3, ...ids(prints(50, 61))]);
    expect(h.tradeGaps()).toEqual([{ from_us: TS + 3, to_us: TS + 50 }]);
    h.release();
  });

  it('reads what traded while the server itself had no stream of the exchange', async () => {
    const rest = { trades: prints(1, 3) };
    const calls = restOf(rest);
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'trades' });
    await tick(10);
    const topic = server.subscribes.find((s) => s.endsWith(':trades:'))!;
    const live = (list: Trade[]) => server.push({ op: 'trades', topic, data: { ...inst, ts_precision: 'ms', trades: list } });
    live(prints(3, 4));
    server.push({ op: 'status', topic, state: 'retrying', provider: null, retry_in_ms: 1000 });
    await tick(5);
    expect(calls).toHaveLength(1);
    rest.trades = prints(1, 9);
    server.push({ op: 'status', topic, state: 'live', provider: 'demo' });
    live(prints(9, 9));
    await tick(20);
    runFrame();
    expect(ids(h.trades())).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(calls).toHaveLength(2);
    h.release();
  });

  it('reads the candles of a pause, as many as it was long', async () => {
    const minute = Math.floor(Date.now() / 60_000);
    const candle = (ago: number): Candle => ({ ts_us: ((minute - ago) * 60_000_000) as never, open: 1, high: 2, low: 1, close: 2, volume: ago });
    const back = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => candle(from - i));
    const rest = { candles: back(300, 200) };
    const calls = restOf(rest);
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'candles', timeframe: '1m' });
    await tick(10);
    const topic = server.subscribes.find((s) => s.endsWith(':candles:1m'))!;
    server.dropAll();
    rest.candles = back(300, 0);
    await tick(60);
    // The server starts with the last few candles of its own.
    server.push({ op: 'candles', topic, data: { ...inst, timeframe: '1m', ts_precision: 'ms', candles: back(3, 0) } });
    await tick(5);
    runFrame();
    expect(h.candles().map((c) => c.volume)).toEqual(back(300, 0).map((c) => c.volume));
    const limit = Number(calls.at(-1)!.searchParams.get('limit'));
    expect(limit).toBeGreaterThanOrEqual(201);
    expect(limit).toBeLessThan(250);
    h.release();
  });

  it('leaves no hole in the candles after a pause longer than a page: the older ones are loaded again', async () => {
    const minute = Math.floor(Date.now() / 60_000);
    const candle = (ago: number): Candle => ({ ts_us: ((minute - ago) * 60_000_000) as never, open: 1, high: 2, low: 1, close: 2, volume: ago });
    const back = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => candle(from - i));
    const rest = { candles: back(3000, 2500) };
    restOf(rest);
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'candles', timeframe: '1m' });
    await tick(10);
    runFrame();
    expect(h.candles()).toHaveLength(500);
    server.dropAll();
    rest.candles = back(3000, 0);
    await tick(60);
    runFrame();
    expect(h.candles().map((c) => c.volume)).toEqual(back(999, 0).map((c) => c.volume));
    expect(await h.loadEarlier()).toBe(500);
    runFrame();
    expect(h.candles().map((c) => c.volume)).toEqual(back(1499, 0).map((c) => c.volume));
    h.release();
  });

  it('says so when the candles of a pause are refused, and reads them after the next sign-in', async () => {
    const minute = Math.floor(Date.now() / 60_000);
    const candle = (ago: number): Candle => ({ ts_us: ((minute - ago) * 60_000_000) as never, open: 1, high: 2, low: 1, close: 2, volume: ago });
    const back = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => candle(from - i));
    let refuse = false;
    vi.stubGlobal('fetch', async (url: string) => {
      if (refuse) return Response.json({ error: { code: 'UNAUTHORIZED', message: 'sign in', retryable: false } }, { status: 401 });
      const limit = Number(new URL(url).searchParams.get('limit'));
      return Response.json({ ...inst, ts_precision: 'ms', timeframe: '1m', candles: back(300, now).slice(-limit) });
    });
    let now = 200;
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'candles', timeframe: '1m' });
    await tick(10);
    refuse = true;
    server.dropAll();
    await tick(60);
    runFrame();
    expect(h.historyError()).toMatchObject({ code: 'UNAUTHORIZED' });
    refuse = false;
    now = 0;
    server.dropAll();
    await tick(60);
    runFrame();
    expect(h.historyError()).toBeNull();
    expect(h.candles().map((c) => c.volume)).toEqual(back(300, 0).map((c) => c.volume));
    h.release();
  });

  it('stops reading what was missed when the last widget leaves', async () => {
    const rest = { trades: prints(1, 3) };
    const calls = restOf(rest);
    const { server, stream, data } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'trades' });
    await tick(10);
    const topic = server.subscribes.find((s) => s.endsWith(':trades:'))!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      server.push({ op: 'trades', topic, data: { ...inst, ts_precision: 'ms', trades: prints(8, 8) } });
      await vi.advanceTimersByTimeAsync(20);
      h.release();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks once when the stream begins with trades the history has', async () => {
    const rest = { trades: prints(1, 3) };
    const calls = restOf(rest);
    const { server, stream, data } = setup();
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'trades' });
    await tick(10);
    const topic = server.subscribes.find((s) => s.endsWith(':trades:'))!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      server.push({ op: 'trades', topic, data: { ...inst, ts_precision: 'ms', trades: prints(3, 5) } });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toHaveLength(1);
      expect(h.tradeGaps()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
    h.release();
  });

  it('marks trades a poll missed since the one before', async () => {
    const rest = { trades: prints(1, 3) };
    restOf(rest);
    const { stream, data, runFrame } = setup({ method: 'rest', rest_intervals_ms: { ...DEFAULT_FETCH.rest_intervals_ms, trades: 30 } });
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'trades' });
    await tick(10);
    rest.trades = prints(2, 5);
    await tick(40);
    runFrame();
    expect(ids(h.trades())).toEqual([1, 2, 3, 4, 5]);
    expect(h.tradeGaps()).toEqual([]);
    rest.trades = prints(20, 22);
    await tick(40);
    runFrame();
    expect(ids(h.trades())).toEqual([1, 2, 3, 4, 5, 20, 21, 22]);
    expect(h.tradeGaps()).toEqual([{ from_us: TS + 5, to_us: TS + 20 }]);
    h.release();
  });

  it('asks for history again when the refusal comes after the subscription: the page was still signing in', async () => {
    const calls = restStub();
    const answers = globalThis.fetch;
    let refuse: (() => void) | undefined;
    vi.stubGlobal('fetch', (url: string) => {
      if (refuse) return answers(url);
      return new Promise<Response>((done) => {
        refuse = () => done(Response.json({ error: { code: 'UNAUTHORIZED', message: 'no', retryable: false } }, { status: 401 }));
      });
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let token: string | undefined = 'ended';
    const { stream, data, runFrame } = setup({}, () => token);
    // The widget is on screen before the sign-in is renewed, and the stream starts after it.
    const c = data.market({ ...inst, type: 'candles', timeframe: '5m' });
    token = 'good';
    stream.start();
    await tick(20);
    expect(c.status()).toBe('live');
    refuse!();
    await tick(10);
    runFrame();
    expect(calls.filter((x) => x.startsWith('/api/v2/market/candles'))).toHaveLength(1);
    expect(c.candles()).toHaveLength(1);
    expect(c.historyPending()).toBe(false);
    c.release();
    warn.mockRestore();
  });

  it('makes no history request while the page has no token', async () => {
    const calls = restStub();
    const { data } = setup({}, () => undefined);
    const c = data.market({ ...inst, type: 'candles', timeframe: '5m' });
    await tick(10);
    expect(calls).toEqual([]);
    expect(c.historyPending()).toBe(false);
    expect(c.historyError()?.code).toBe('UNAUTHORIZED');
    c.release();
  });

  it('says why the history was refused until another sign-in asks for it again', async () => {
    restStub();
    const answers = globalThis.fetch;
    let token: string | undefined;
    vi.stubGlobal('fetch', async (url: string) => (token === undefined ? Response.json({ error: 'Access token required' }, { status: 401 }) : answers(url)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { server, stream, data, runFrame } = setup({}, () => token);
    stream.start();
    await tick(10);
    const c = data.market({ ...inst, type: 'candles', timeframe: '5m' });
    await tick(10);
    runFrame();
    // A guest: the stream is open, the history is not.
    expect(c.status()).toBe('live');
    expect(c.error()).toBeNull();
    expect(c.historyError()).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(c.historyPending()).toBe(false);
    // Signed in: the refusal was for the guest, the read is made again on the new connection.
    token = 'good';
    expect(c.historyError()).toBeNull();
    expect(c.historyPending()).toBe(true);
    server.dropAll();
    await tick(60);
    runFrame();
    expect(c.candles()).toHaveLength(1);
    expect(c.historyPending()).toBe(false);
    expect(c.historyError()).toBeNull();
    c.release();
    warn.mockRestore();
  });

  it('asks for a refused history again when the open socket takes a renewed token', async () => {
    const calls = restStub();
    const answers = globalThis.fetch;
    let token = 'ended';
    vi.stubGlobal('fetch', async (url: string) => (token === 'ended' ? Response.json({ error: { code: 'UNAUTHORIZED', message: 'no', retryable: false } }, { status: 401 }) : answers(url)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { stream, data, runFrame, renewed } = setup({}, () => token);
    stream.start();
    await tick(10);
    const c = data.market({ ...inst, type: 'candles', timeframe: '5m' });
    await tick(10);
    runFrame();
    expect(c.historyError()).toMatchObject({ code: 'UNAUTHORIZED' });
    token = 'good';
    renewed();
    await tick(10);
    runFrame();
    expect(calls.filter((x) => x.startsWith('/api/v2/market/candles'))).toHaveLength(1);
    expect(c.candles()).toHaveLength(1);
    c.release();
    warn.mockRestore();
  });

  it('reads the whole history once a poll that was refused is allowed', async () => {
    const calls = restStub();
    const answers = globalThis.fetch;
    let token: string | undefined;
    vi.stubGlobal('fetch', async (url: string) => (token === undefined ? Response.json({ error: 'Access token required' }, { status: 401 }) : answers(url)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { stream, data, runFrame, settings } = setup({ method: 'rest' }, () => token);
    settings.rest_intervals_ms.candles = 20;
    stream.start();
    await tick(10);
    const c = data.market({ ...inst, type: 'candles', timeframe: '5m' });
    await tick(10);
    runFrame();
    expect(c.status()).toBe('polling');
    expect(c.error()).toMatchObject({ code: 'UNAUTHORIZED' });
    token = 'good';
    await tick(50);
    runFrame();
    expect(c.error()).toBeNull();
    expect(c.historyError()).toBeNull();
    expect(c.candles()).toHaveLength(1);
    expect(calls.find((x) => x.startsWith('/api/v2/market/candles'))).toContain('limit=500');
    c.release();
    warn.mockRestore();
  });

  it('polls at once after a sign-in what was refused before it', async () => {
    restStub();
    const answers = globalThis.fetch;
    let token: string | undefined;
    vi.stubGlobal('fetch', async (url: string) => (token === undefined ? Response.json({ error: 'Access token required' }, { status: 401 }) : answers(url)));
    const { server, stream, data, runFrame, settings } = setup({ method: 'rest' }, () => token);
    settings.rest_intervals_ms.trades = 60_000;
    stream.start();
    await tick(10);
    const t = data.market({ ...inst, type: 'trades' });
    await tick(10);
    runFrame();
    expect(t.error()).toMatchObject({ code: 'UNAUTHORIZED' });
    token = 'good';
    server.dropAll();
    await tick(60);
    runFrame();
    expect(t.error()).toBeNull();
    expect(t.trades()).toHaveLength(2);
    t.release();
  });

  it('asks for history again where it failed: on the next connection, and soon after a passing failure', async () => {
    const calls = restStub();
    const answers = globalThis.fetch;
    let refusal: { code: string; status: number; retryable: boolean } | null = { code: 'UNAUTHORIZED', status: 401, retryable: false };
    vi.stubGlobal('fetch', async (url: string) => {
      if (!refusal) return answers(url);
      calls.push('refused');
      return Response.json({ error: { code: refusal.code, message: 'no', retryable: refusal.retryable } }, { status: refusal.status });
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { server, stream, data, runFrame } = setup();
    stream.start();
    await tick(10);
    const c = data.market({ ...inst, type: 'candles', timeframe: '5m' });
    expect(c.historyPending()).toBe(true);
    await tick(10);
    runFrame();
    expect(calls).toEqual(['refused']);
    expect(c.candles()).toEqual([]);
    // Refused for good until something changes: nothing to wait for.
    expect(c.historyPending()).toBe(false);
    // The user signs in: the stream connects again, with the new token.
    refusal = null;
    server.dropAll();
    await tick(60);
    runFrame();
    expect(c.candles()).toHaveLength(1);
    expect(calls.filter((x) => x.startsWith('/api/v2/market/candles'))).toHaveLength(1);
    c.release();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      refusal = { code: 'UPSTREAM_UNAVAILABLE', status: 502, retryable: true };
      const t = data.market({ ...inst, type: 'trades' });
      await vi.advanceTimersByTimeAsync(100);
      expect(t.historyPending()).toBe(true); // it is asked again
      refusal = null;
      await vi.advanceTimersByTimeAsync(HISTORY_RETRY_MS);
      runFrame();
      expect(t.trades()).toHaveLength(2);
      expect(t.historyPending()).toBe(false);
      t.release();
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it('reads older candles before the oldest one on request, once at a time, until the source has none', async () => {
    const MIN = 60_000_000;
    const candle = (i: number) => ({ ts_us: TS + i * MIN, open: 1, high: 2, low: 1, close: 2, volume: i });
    const calls: string[] = [];
    let olderPages = [[candle(-3), candle(-2), candle(-1), candle(0)], [] as ReturnType<typeof candle>[]];
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      calls.push(u.pathname + u.search);
      const base = { ...inst, ts_precision: 'ms', timeframe: '1m' };
      if (u.searchParams.has('since_us')) return Response.json({ ...base, candles: olderPages.shift() ?? [] });
      return Response.json({ ...base, candles: [candle(0), candle(1)] });
    });
    const { data, runFrame } = setup();
    const c = data.market({ ...inst, type: 'candles', timeframe: '1m' });
    await tick(10);
    runFrame();
    expect(c.candles().map((x) => x.volume)).toEqual([0, 1]);
    const [a, b] = [c.loadEarlier(), c.loadEarlier()];
    expect(await a).toBe(3);
    expect(await b).toBe(3);
    runFrame();
    expect(c.candles().map((x) => x.volume)).toEqual([-3, -2, -1, 0, 1]);
    const older = calls.filter((x) => x.includes('since_us'));
    expect(older).toHaveLength(1);
    expect(older[0]).toContain(`since_us=${TS - 500 * MIN}`);
    expect(older[0]).toContain('limit=500');
    expect(await c.loadEarlier()).toBe(0);
    expect(await c.loadEarlier()).toBe(0);
    expect(calls.filter((x) => x.includes('since_us'))).toHaveLength(2);
    olderPages = [];
    c.release();
  });

  it('keeps the older candles it read past the live cap, up to the history cap', async () => {
    const MIN = 60_000_000;
    const candle = (i: number) => ({ ts_us: TS + i * MIN, open: 1, high: 2, low: 1, close: 2, volume: i });
    let olderReads = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      if (u.searchParams.has('since_us')) olderReads++;
      const base = { ...inst, ts_precision: 'ms', timeframe: '1m' };
      if (u.searchParams.has('since_us')) return Response.json({ ...base, candles: [candle(-2), candle(-1)] });
      return Response.json({ ...base, candles: [candle(0), candle(1), candle(2)] });
    });
    const server = new FakeServer();
    const stream = createStream({ url: () => 'wss://x/api/v2/stream', token: () => 'good', WebSocketImpl: server.WebSocket, tokenCheckMs: 1_000_000, retryMs: [5, 5, 5], slowRetryMs: 50 });
    const frames: Array<() => void> = [];
    const data = createDataClient({
      stream,
      target: { baseUrl: () => 'https://server.test', token: () => 'good' },
      fetchSettings: () => structuredClone(DEFAULT_FETCH),
      frame: (fn) => void frames.push(fn),
      candlesMax: 3,
      candlesHistoryMax: 4,
    });
    data.start();
    stops.push(() => { data.stop(); stream.stop(); });
    const c = data.market({ ...inst, type: 'candles', timeframe: '1m' });
    await tick(10);
    // Room for one more: the newest of the older candles comes in, and stays.
    expect(await c.loadEarlier()).toBe(1);
    for (const f of frames.splice(0)) f();
    flush();
    expect(c.candles().map((x) => x.volume)).toEqual([-1, 0, 1, 2]);
    // Full: no more reads.
    expect(await c.loadEarlier()).toBe(0);
    expect(olderReads).toBe(1);
    c.release();
  });

  it('asks the chosen provider for live data only, and leaves the pick to the server where it has none', async () => {
    const calls = restStub();
    const { server, stream, data } = setup({ provider: 'stream' });
    stream.start();
    await tick(10);
    const book = data.market({ ...inst, type: 'orderbook' });
    const trades = data.market({ ...inst, type: 'trades' });
    await tick(10);
    flush();
    expect(server.subscribes).toEqual(['stream:binance:spot:BTC/USDT:orderbook:', 'stream:binance:spot:BTC/USDT:trades:']);
    expect(book.provider()).toBe('stream');
    // History has no such pin: the server reads it from the provider it picks.
    expect(calls.filter((x) => x.includes('provider='))).toEqual([]);
    book.release();
    trades.release();
    for (const code of ['BAD_SYMBOL', 'NO_PROVIDER', 'NOT_SUPPORTED', 'NOT_FOUND'] as const) {
      server.refusals = { stream: code };
      server.subscribes = [];
      const h = data.market({ ...inst, type: 'ticker' });
      await tick(10);
      flush();
      expect(server.subscribes).toEqual(['stream:binance:spot:BTC/USDT:ticker:', 'auto:binance:spot:BTC/USDT:ticker:']);
      expect(h.status()).toBe('live');
      expect(h.provider()).toBe('demo');
      expect(h.error()).toBeNull();
      h.release();
    }
  });

  it('shows the refusal of a provider the widget itself named', async () => {
    restStub();
    const { server, stream, data } = setup();
    server.refusals = { other: 'NO_PROVIDER' };
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'ticker', provider: 'other' });
    await tick(10);
    flush();
    expect(server.subscribes).toEqual(['other:binance:spot:BTC/USDT:ticker:']);
    expect(h.error()?.code).toBe('NO_PROVIDER');
    h.release();
  });

  it('moves open entries when the provider or the method changes, and only those that change', async () => {
    const calls = restStub();
    const { server, stream, data, settings } = setup();
    stream.start();
    await tick(10);
    const auto = data.market({ ...inst, type: 'ticker' });
    const own = data.market({ ...inst, type: 'orderbook', provider: 'demo' });
    await tick(10);
    server.subscribes = [];
    settings.provider = 'stream';
    data.refresh();
    await tick(10);
    flush();
    expect(server.unsubscribes).toEqual(['auto:binance:spot:BTC/USDT:ticker:']);
    expect(server.subscribes).toEqual(['stream:binance:spot:BTC/USDT:ticker:']);
    expect(auto.provider()).toBe('stream');
    expect(own.status()).toBe('live');
    // Nothing changed: nothing moves.
    data.refresh();
    await tick(5);
    expect(server.subscribes).toHaveLength(1);
    // REST and back.
    settings.method = 'rest';
    data.refresh();
    await tick(10);
    flush();
    expect(server.unsubscribes).toHaveLength(3);
    expect(auto.status()).toBe('polling');
    expect(auto.isFallback()).toBe(false);
    expect(calls.some((x) => x.startsWith('/api/v2/market/ticker'))).toBe(true);
    settings.method = 'websocket';
    data.refresh();
    await tick(10);
    flush();
    expect(auto.status()).toBe('live');
    expect(own.status()).toBe('live');
    auto.release();
    own.release();
  });

  it('leaves a topic the server has not answered for yet, so the next one to it is not refused', async () => {
    restStub();
    const { server, stream, data, settings } = setup();
    server.holdSubscribed = true;
    stream.start();
    await tick(10);
    const k = { ...inst, type: 'ticker' as const };
    data.market(k).release();
    const h = data.market(k);
    settings.provider = 'stream';
    data.refresh();
    settings.provider = null;
    data.refresh();
    await tick(10);
    const topic = 'auto:binance:spot:BTC/USDT:ticker:';
    expect(server.subscribes).toEqual([topic, topic, 'stream:binance:spot:BTC/USDT:ticker:', topic]);
    expect(server.unsubscribes).toEqual([topic, topic, 'stream:binance:spot:BTC/USDT:ticker:']);
    // The late answers of the ones it left change nothing; the last one counts.
    server.release();
    await tick(10);
    flush();
    expect(h.status()).toBe('live');
    expect(h.error()).toBeNull();
    expect(h.provider()).toBe('demo');
    expect(server.unsubscribes).toHaveLength(3);
    h.release();
    await tick(5);
    expect(server.unsubscribes.at(-1)).toBe(topic);
  });

  it('polls REST as a fallback once the quick retries are spent, and goes back to the stream', async () => {
    const calls = restStub();
    const { server, stream, data } = setup({ rest_intervals_ms: { ...DEFAULT_FETCH.rest_intervals_ms, ticker: 1000 } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'ticker' });
    await tick(5);
    flush();
    expect(h.status()).toBe('live');
    // The server goes away: sockets close and new ones fail.
    server.down = true;
    server.dropAll();
    await tick(700);
    flush();
    expect(stream.failures()).toBeGreaterThan(3);
    expect(h.status()).toBe('polling');
    expect(h.isFallback()).toBe(true);
    expect(h.transport()).toBe('rest');
    expect(calls.some((x) => x.startsWith('/api/v2/market/ticker'))).toBe(true);
    // It comes back: the next retry (50 ms here, 15 s live) subscribes again.
    server.down = false;
    server.subscribes = [];
    await tick(120);
    flush();
    expect(server.subscribes).toEqual(['auto:binance:spot:BTC/USDT:ticker:']);
    expect(h.status()).toBe('live');
    expect(h.isFallback()).toBe(false);
    warn.mockRestore();
    h.release();
  });

  it('goes back to the stream with the first answer of a server that was away', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      restStub();
      const answer = globalThis.fetch;
      const { server, stream, data } = setup({ rest_intervals_ms: { ...DEFAULT_FETCH.rest_intervals_ms, ticker: 1000 } }, undefined, { slowRetryMs: 1_000_000 });
      vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
        if (server.down) throw new TypeError('refused');
        return answer(...a);
      });
      stream.start();
      await vi.advanceTimersByTimeAsync(10);
      const h = data.market({ ...inst, type: 'ticker' });
      await vi.advanceTimersByTimeAsync(10);
      server.down = true;
      server.dropAll();
      await vi.advanceTimersByTimeAsync(5000);
      flush();
      expect(h.status()).toBe('polling');
      server.down = false;
      await vi.advanceTimersByTimeAsync(1100);
      flush();
      expect(h.status()).toBe('live');
      expect(h.isFallback()).toBe(false);
      h.release();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('polls without the fallback mark when the user chose REST', async () => {
    restStub();
    const { stream, data, runFrame } = setup({ method: 'rest' });
    stream.start();
    await tick(10);
    const h = data.market({ ...inst, type: 'orderbook' });
    await tick(10);
    runFrame();
    expect(h.status()).toBe('polling');
    expect(h.isFallback()).toBe(false);
    expect(h.book()).toMatchObject({ bids: [[99, 1]], asks: [[101, 2]], ts_precision: 'ms' });
    h.release();
  });

  it('polls account balances', async () => {
    const calls = restStub();
    const { data } = setup();
    const a = data.account({ account_id: 'a1', exchange: 'binance', type: 'balances' });
    await tick(10);
    flush();
    expect(calls[0]).toBe('/api/v2/account/balances?account_id=a1&exchange=binance');
    expect(a.balances()?.balances[0]).toMatchObject({ asset: 'USDT', total: 10 });
    a.release();
  });

  it('polls isolated margin balances with wallet and symbol separately from cross margin (#497)', async () => {
    const calls = restStub();
    const { data } = setup();
    const iso = data.account({ account_id: 'a1', exchange: 'binance', market: 'margin', type: 'balances', wallet: 'isolated', symbol: 'BTC/USDT' });
    const cross = data.account({ account_id: 'a1', exchange: 'binance', market: 'margin', type: 'balances', wallet: 'cross', symbol: 'BTC/USDT' });
    await tick(10);
    flush();
    expect(iso.key).not.toBe(cross.key);
    expect(calls).toContain('/api/v2/account/balances?account_id=a1&exchange=binance&market=margin&wallet=isolated&symbol=BTC%2FUSDT');
    expect(calls).toContain('/api/v2/account/balances?account_id=a1&exchange=binance&market=margin&wallet=cross');
    iso.release();
    cross.release();
  });

  it('stops the poll of a released account entry that a new one replaced', async () => {
    vi.useFakeTimers();
    try {
      restStub();
      const { data } = setup();
      const base = vi.getTimerCount();
      const k = { account_id: 'a1', exchange: 'binance', type: 'orders' as const };
      const first = data.account(k);
      first.release();
      const second = data.account(k);
      await vi.advanceTimersByTimeAsync(5);
      // One poll timer: the replaced entry's request ended without scheduling another.
      expect(vi.getTimerCount()).toBe(base + 1);
      second.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads own fills from the session start, then only new ones, paging through a full page at once', async () => {
    const calls: string[] = [];
    const fill = (n: number) => ({ id: `f${n}`, exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', order_id: null, side: 'buy', price: 100, amount: 1, cost: 100, fee: null, taker_or_maker: null, ts_us: TS + n, ts_precision: 'ms' });
    let fills = Array.from({ length: 1001 }, (_, n) => fill(n));
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      calls.push(u.pathname + u.search);
      const since = Number(u.searchParams.get('since_us'));
      // The second page waits until the test has looked.
      if (calls.length === 2) await held;
      return Response.json({ account_id: 'a1', trades: fills.filter((f) => f.ts_us >= since).slice(0, Number(u.searchParams.get('limit'))) });
    });
    const { data } = setup();
    const h = data.account({ account_id: 'a1', exchange: 'binance', market: 'spot', type: 'myTrades', symbol: 'BTC/USDT', since_us: TS });
    // While the second page is out, the first one is not shown on its own.
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    flush();
    expect(h.myTrades()).toBeNull();
    expect(h.readSpan()).toBeNull();
    release();
    await tick(20);
    flush();
    expect(calls[0]).toBe(`/api/v2/account/my-trades?account_id=a1&exchange=binance&market=spot&symbol=BTC%2FUSDT&since_us=${TS}&limit=1000`);
    // A full page is followed at once by the next one, from the newest fill held.
    expect(calls[1]).toContain(`since_us=${TS + 999}`);
    expect(calls).toHaveLength(2);
    expect(h.myTrades()?.trades).toHaveLength(1001);
    expect(h.readSpan()!.read).toBeGreaterThanOrEqual(h.readSpan()!.sent);
    fills = [...fills, fill(1001)];
    h.refresh();
    await tick(10);
    flush();
    expect(calls[2]).toContain(`since_us=${TS + 1000}`);
    expect(h.myTrades()?.trades.slice(-2).map((f) => f.id)).toEqual(['f1000', 'f1001']);
    h.release();
  });

  it('polls own orders and positions of one symbol, and reads an account again on demand', async () => {
    const calls = restStub();
    const { data } = setup();
    const o = data.account({ account_id: 'a1', exchange: 'binance', market: 'spot', type: 'orders', symbol: 'BTC/USDT' });
    const p = data.account({ account_id: 'a1', exchange: 'binance', market: 'futures', type: 'positions', symbol: 'BTC/USDT:USDT' });
    const other = data.account({ account_id: 'a2', exchange: 'binance', type: 'orders' });
    await tick(10);
    flush();
    expect(calls).toEqual([
      '/api/v2/account/orders?account_id=a1&exchange=binance&market=spot&symbol=BTC%2FUSDT',
      '/api/v2/account/positions?account_id=a1&exchange=binance&market=futures&symbols=BTC%2FUSDT%3AUSDT',
      '/api/v2/account/orders?account_id=a2&exchange=binance',
    ]);
    expect(o.orders()?.orders[0]?.id).toBe('o1');
    expect(p.positions()?.positions).toEqual([]);
    data.refreshAccount('a1');
    await tick(10);
    flush();
    expect(calls.slice(3).map((c) => c.split('?')[0])).toEqual(['/api/v2/account/orders', '/api/v2/account/positions']);
    expect(o.orders()?.orders[0]?.id).toBe('o4');
    o.release();
    p.release();
    other.release();
  });

  describe('own orders on the stream', () => {
    const topic = 'account:a1:binance:spot:BTC/USDT:orders';
    const own = (id: string, filled = 0, status = 'open') => ({ ...inst, id, filled, amount: 2, status }) as unknown as Order;
    const key = { account_id: 'a1', ...inst, type: 'orders' as const };

    /** A signed-in page that shows the orders of one symbol, with the paths it asked for. */
    async function page(prepare: (server: FakeServer) => void = (server) => void (server.ordersRefusal = null)) {
      vi.useFakeTimers();
      stops.push(() => vi.useRealTimers());
      const all = restStub();
      const t = setup();
      prepare(t.server);
      t.stream.start();
      await vi.advanceTimersByTimeAsync(5);
      const handle = t.data.account(key);
      const wait = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms);
        flush();
      };
      const push = async (snapshot: boolean, ...orders: Order[]) => {
        t.server.push({ op: 'orders', topic, snapshot, data: { account_id: 'a1', orders } });
        await wait(5);
      };
      const asked = () => all.splice(0).map((c) => c.split('?')[0]!.split('/').pop());
      const shown = () => handle.orders()?.orders.map((o) => [o.id, o.filled]);
      await wait(5);
      return { ...t, handle, wait, push, asked, shown };
    }

    it('are read once, and then only heard of', async () => {
      const { server, handle, wait, push, asked, shown } = await page();
      expect(server.subscribes).toEqual([topic]);
      expect([asked(), handle.status()]).toEqual([['orders'], 'polling']);
      await push(true, own('1'), own('2'));
      expect([shown(), handle.status()]).toEqual([[['1', 0], ['2', 0]], 'live']);
      await push(false, own('2', 0, 'canceled'), own('3'));
      expect(shown()).toEqual([['1', 0], ['3', 0]]);
      asked();
      await wait(3 * TRADING_POLL_MS);
      expect(asked()).toEqual([]);

      server.push({ op: 'status', topic, state: 'retrying', provider: 'x', retry_in_ms: 2000, error: { code: 'TIMEOUT', message: 'slow', retryable: true } });
      await wait(5);
      expect([handle.status(), handle.error()?.code, asked()]).toEqual(['retrying', 'TIMEOUT', []]);
      handle.release();
      await wait(TRADING_POLL_MS);
      expect([server.unsubscribes, asked()]).toEqual([[topic], []]);
    });

    it('that fill have the positions, fills and balances of the account read at once', async () => {
      const { data, wait, push, asked } = await page();
      await push(true, own('1'));
      await wait(TRADING_POLL_MS);
      const fills = data.account({ ...key, type: 'myTrades' });
      const others = data.account({ ...key, account_id: 'a2', type: 'myTrades' });
      await wait(5);
      asked();
      await push(false, own('1', 1));
      await push(false, own('1', 2, 'closed'));
      await wait(FILL_READ_MS);
      expect(asked()).toEqual(['my-trades']);
      // An order that is gone with nobody knowing how it ended may have filled.
      await push(true, own('5'));
      await push(true);
      await wait(TRADING_POLL_MS);
      expect(asked()).toEqual(['my-trades']);
      fills.release();
      others.release();
    });

    it('are polled where the server refuses to stream them, or is too old for it', async () => {
      const refused = await page(() => {});
      expect(refused.server.subscribes).toEqual([topic]);
      await refused.wait(TRADING_POLL_MS);
      expect([refused.asked(), refused.handle.status(), refused.handle.error()]).toEqual([['orders', 'orders'], 'polling', null]);

      const old = await page((server) => void (server.contract = '1.27.0'));
      expect(old.server.subscribes).toEqual([]);
      await old.wait(TRADING_POLL_MS);
      expect(old.asked()).toEqual(['orders', 'orders']);
    });

    it('are polled again when the server or the connection ends the subscription', async () => {
      const { server, handle, wait, push, asked } = await page();
      await push(true, own('1'));
      asked();
      server.push({ op: 'error', topic, error: { code: 'UNAUTHORIZED', message: 'signed out', retryable: false }, fatal: true });
      await wait(5);
      expect([asked(), handle.status()]).toEqual([['orders'], 'polling']);

      server.subscribes.length = 0;
      for (const socket of server.sockets) socket.serverClose(1006);
      await wait(600);
      expect(server.subscribes).toEqual([topic]);
      await push(true, own('1'));
      asked();
      server.refuse = true;
      for (const socket of server.sockets) socket.serverClose(1006);
      await wait(600);
      expect(asked()).toEqual(['orders']);
      expect(handle.status()).toBe('polling');
    });
  });
});
