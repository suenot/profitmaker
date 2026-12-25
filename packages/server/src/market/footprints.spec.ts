import { describe, expect, it, vi } from 'vitest';
import { asTsUs, type Footprint, type StreamChannel, type StreamServerMessage, type Trade, type Trades } from '@profitmaker/types/contract';
import { ContractError } from './errors';
import { Footprints, type FootprintChannel, type FootprintsOptions } from './footprints';
import { T, tick } from './testing';

const inst = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;
const ch = (over: Partial<FootprintChannel> = {}): FootprintChannel => ({ ...inst, timeframe: '1m', ...over });
/** Seconds after T, amount 1 each. */
const tape = (at: number[], name = 'a'): Trades => ({
  ...inst,
  ts_precision: 'ms',
  trades: at.map((s): Trade => ({ id: `${name}${s}`, ts_us: asTsUs(T + s * 1_000_000), price: 100, amount: 1, side: 'buy' })),
});

function setup(options: Partial<FootprintsOptions> = {}) {
  const watched: Array<{ channel: StreamChannel; send: (m: StreamServerMessage) => void; stopped: boolean }> = [];
  const reads: Array<{ channel: StreamChannel; answer: (t: Trades) => Promise<void>; fail: () => Promise<void> }> = [];
  const footprints = new Footprints({
    watch: (channel, send) => {
      const w = { channel, send, stopped: false };
      watched.push(w);
      return () => {
        w.stopped = true;
      };
    },
    recentTrades: (channel) =>
      new Promise((resolve, reject) => {
        reads.push({
          channel,
          answer: (value) => (resolve({ value, provider: 'listing', transport: 'push' }), tick()),
          fail: () => (reject(new Error('no')), tick()),
        });
      }),
    flushMs: 0,
    ...options,
  });
  const follow = (channel = ch()) => {
    const got: Array<[string, unknown]> = [];
    const last = () => got.filter(([op]) => op === 'snapshot' || op === 'delta').at(-1)?.[1] as Footprint | undefined;
    const follower = footprints.follow(channel, {
      source: (provider, transport) => got.push(['source', `${provider} ${transport}`]),
      update: (data, snapshot) => got.push([snapshot ? 'snapshot' : 'delta', data]),
      status: (m) => got.push(['status', m.state]),
      failed: (error) => got.push(['failed', error.code]),
    });
    return { ...follower, got, last, ops: () => got.map(([op]) => op) };
  };
  const live = (w = watched[0]!, provider = 'live') =>
    w.send({ op: 'subscribed', id: '1', topic: 't', provider, transport: 'push', interval_ms: null });
  const trade = async (t: Trades, w = watched[0]!) => {
    w.send({ op: 'trades', topic: 't', data: t });
    await tick();
  };
  return { footprints, watched, reads, follow, live, trade };
}

const count = (f: Footprint | null | undefined) => f?.bars.reduce((n, b) => n + b.trades, 0);

describe('Footprints', () => {
  it('shows what a quiet market lists before anybody trades', async () => {
    const { follow, reads } = setup();
    const a = follow();
    expect(a.snapshot()).toBeNull();
    await reads[0]!.answer(tape([1, 2]));
    expect(a.ops()).toEqual(['source', 'snapshot']);
    expect(a.got[0]![1]).toBe('listing push');
    expect(a.last()).toMatchObject({ ...inst, timeframe: '1m', ts_precision: 'ms', since_us: T + 1_000_000, bars: [{ trades: 2 }] });
  });

  it('joins the listed trades and the live ones without a hole and without counting twice', async () => {
    const { follow, reads, live, trade } = setup();
    const a = follow();
    await reads[0]!.answer(tape([1, 2, 3]));
    live();
    // The stream numbers its trades differently; 4 was printed before it came up.
    await trade(tape([5, 6], 'stream'));
    expect(reads).toHaveLength(2);
    expect(reads[1]!.channel.provider).toBe('live');
    await reads[1]!.answer(tape([2, 3, 4, 5, 6]));
    expect(count(a.last())).toBe(6);
    await trade(tape([7], 'stream'));
    expect(a.got.at(-1)![0]).toBe('delta');
    expect(count(a.snapshot())).toBe(7);
  });

  it('reads once more for what was missed while the trades were down', async () => {
    const { follow, reads, live, trade, watched } = setup();
    const a = follow();
    live();
    await trade(tape([10]));
    await reads[0]!.answer(tape([1, 10]));
    watched[0]!.send({ op: 'status', topic: 't', state: 'retrying', provider: null, retry_in_ms: 1000 });
    watched[0]!.send({ op: 'status', topic: 't', state: 'live', provider: 'other' });
    await trade(tape([10, 30], 'other'));
    await reads.at(-1)!.answer(tape([1, 10, 20, 30], 'other'));
    expect(a.ops().filter((op) => op === 'status')).toHaveLength(2);
    expect(count(a.snapshot())).toBe(4);
  });

  it('one tape for every timeframe; it outlives its readers for a while', async () => {
    vi.useFakeTimers();
    try {
      const { follow, reads, watched, footprints } = setup({ graceMs: 1000 });
      const a = follow();
      const b = follow(ch({ timeframe: '5s' }));
      expect(watched).toHaveLength(1);
      expect(watched[0]!.channel).toEqual({ ...inst, type: 'trades' });
      void reads[0]!.answer(tape([1, 9]));
      await vi.advanceTimersByTimeAsync(10);
      expect([a.last()!.bars.length, b.last()!.bars.length]).toEqual([1, 2]);
      a.close();
      b.close();
      await vi.advanceTimersByTimeAsync(900);
      const back = follow();
      expect(back.ops()).toEqual(['source', 'snapshot']);
      back.close();
      await vi.advanceTimersByTimeAsync(900);
      await footprints.read(ch());
      await vi.advanceTimersByTimeAsync(900);
      expect(watched[0]!.stopped).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(watched[0]!.stopped).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes a fatal error on, also one that comes at once', async () => {
    const { follow, watched } = setup();
    const a = follow();
    watched[0]!.send({ op: 'error', topic: 't', error: ContractError.of('BAD_SYMBOL', 'no').body, fatal: true });
    expect(a.got).toEqual([['failed', 'BAD_SYMBOL']]);
    follow();
    expect(watched).toHaveLength(2);

    const refused = setup({
      watch: (_channel, send) => {
        send({ op: 'error', topic: 't', error: ContractError.of('NO_PROVIDER', 'none').body, fatal: true });
        return () => undefined;
      },
    });
    expect(() => refused.follow()).toThrow('none');
  });

  it('makes room by dropping the tape unread for longest', async () => {
    const { follow, watched } = setup({ maxTapes: 2 });
    const a = follow();
    const b = follow(ch({ symbol: 'ETH/USDT' }));
    expect(() => follow(ch({ symbol: 'SOL/USDT' }))).toThrow(/as many footprints/);
    b.close();
    a.close();
    follow(ch({ symbol: 'SOL/USDT' }));
    expect(watched.map((w) => w.stopped)).toEqual([false, true, false]);
  });

  it('answers a read once the trades are in, or says why not', async () => {
    const { footprints, reads } = setup({ firstTradesMs: 20 });
    const first = footprints.read(ch(), 1);
    await reads[0]!.answer(tape([1, 61]));
    await expect(first).resolves.toMatchObject({ provider: 'listing', value: { bars: [{ ts_us: T + 60_000_000 }] } });

    // Expected before the feed fails: on a busy machine the read is refused first, by its own time limit.
    const none = expect(footprints.read(ch({ symbol: 'ETH/USDT' }))).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE' } });
    await reads[1]!.fail();
    await none;
  });
});
