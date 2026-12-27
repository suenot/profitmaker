import { describe, expect, it } from 'vitest';
import type { StreamChannel, StreamServerMessage } from '@profitmaker/types/contract';
import { ContractError } from './errors';
import { StreamHub, type HubClient, type UsageHandle } from './hub';
import { MarketRegistry } from './registry';
import { book, caps, fakeProvider, manualStream, tick, ticker, trades } from './testing';
import type { MarketProvider } from './provider';

const inst = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;
const ch = (over: Partial<StreamChannel> = {}): StreamChannel => ({ ...inst, type: 'orderbook', ...over });

/** Sleep that waits until the test releases it. */
function controlledSleep() {
  const waiting: Array<{ ms: number; resolve: () => void }> = [];
  return {
    sleep: (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        const entry = { ms, resolve };
        waiting.push(entry);
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    waits: () => waiting.map((w) => w.ms),
    async release() {
      const batch = waiting.splice(0);
      for (const w of batch) w.resolve();
      await tick();
    },
  };
}

function setup(providers: MarketProvider[], extra: { usage?: (c: HubClient, ch: StreamChannel) => UsageHandle | undefined } = {}) {
  const clients = new Map<string, HubClient & { got: StreamServerMessage[]; topics: Set<string> }>();
  const sleep = controlledSleep();
  const registry = new MarketRegistry(() => providers);
  const hub = new StreamHub({
    registry,
    sleep: sleep.sleep,
    footprints: { flushMs: 0 },
    publish: (topic, text) => {
      for (const c of clients.values()) if (c.topics.has(topic)) c.got.push(JSON.parse(text));
    },
    ...(extra.usage ? { usage: extra.usage } : {}),
  });
  const client = (id: string) => {
    const c = {
      id,
      got: [] as StreamServerMessage[],
      topics: new Set<string>(),
      send(m: StreamServerMessage) {
        this.got.push(m);
      },
      join(t: string) {
        this.topics.add(t);
      },
      leave(t: string) {
        this.topics.delete(t);
      },
    };
    clients.set(id, c);
    return c;
  };
  return { hub, client, sleep, registry };
}

const ops = (c: { got: StreamServerMessage[] }) => c.got.map((m) => m.op);

describe('StreamHub, push', () => {
  it('one source for two clients; snapshot, deltas, late joiner, last leave stops it', async () => {
    const src = manualStream();
    const p = fakeProvider({ id: 'ccxt', stream: src.stream });
    const { hub, client } = setup([p]);
    const a = client('a');
    hub.subscribe(a, 'r1', ch());
    await tick();
    src.push({ type: 'orderbook', data: book(inst, [[100, 1]], [[101, 1]]) });
    await tick();
    expect(ops(a)).toEqual(['subscribed', 'book_snapshot']);
    expect(a.got[0]).toMatchObject({ op: 'subscribed', id: 'r1', provider: 'ccxt', transport: 'push', interval_ms: null });

    src.push({ type: 'orderbook', data: book(inst, [[100, 2]], [[101, 1]]) });
    await tick();
    expect(a.got[2]).toMatchObject({ op: 'book_delta', data: { seq: 1, bids: [[100, 2]], asks: [] } });

    const b = client('b');
    hub.subscribe(b, 'r2', ch());
    expect(ops(b)).toEqual(['subscribed', 'book_snapshot']);
    expect(b.got[1]).toMatchObject({ seq: 1, data: { bids: [[100, 2]] } });
    expect(src.opened).toBe(1);

    hub.resync(b, b.got[0]!.op === 'subscribed' ? (b.got[0] as { topic: string }).topic : '');
    expect(b.got.at(-1)).toMatchObject({ op: 'book_snapshot', seq: 1 });

    const topic = (a.got[0] as { topic: string }).topic;
    hub.unsubscribe(a, topic);
    expect(a.got.at(-1)).toEqual({ op: 'unsubscribed', topic });
    hub.drop(b);
    await tick();
    expect(src.closed).toBe(1);
    expect(hub.stats()).toEqual({ topics: 0, clients: 0 });
  });

  it('trades go out once each; candles only when they change', async () => {
    const src = manualStream();
    const { hub, client } = setup([fakeProvider({ id: 'ccxt', stream: src.stream })]);
    const a = client('a');
    hub.subscribe(a, 't', ch({ type: 'trades' }));
    await tick();
    src.push({ type: 'trades', data: trades(inst, ['1', '2']) });
    src.push({ type: 'trades', data: trades(inst, ['2', '3']) });
    await tick();
    const sent = a.got.filter((m) => m.op === 'trades').map((m) => (m as { data: { trades: Array<{ id: string }> } }).data.trades.map((t) => t.id));
    expect(sent).toEqual([['1', '2'], ['3']]);
  });

  it('a stream that cannot push falls back to polling the same provider', async () => {
    const p = fakeProvider({
      id: 'ccxt',
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            throw ContractError.of('NOT_SUPPORTED', 'no watchTicker');
          },
        }),
      }),
    });
    const { hub, client, sleep } = setup([p]);
    const a = client('a');
    hub.subscribe(a, 'k', ch({ type: 'ticker' }));
    await tick();
    expect(a.got[0]).toMatchObject({ op: 'subscribed', transport: 'pull', interval_ms: 5_000 });
    expect(ops(a)).toContain('ticker');
    expect(sleep.waits()).toEqual([5_000]);
  });
});

describe('StreamHub, footprint', () => {
  const footprints = (c: { got: StreamServerMessage[] }) => c.got.flatMap((m) => (m.op === 'footprint' ? [m] : []));
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('adds up the trades topic: snapshot, changes, late joiner, resync', async () => {
    const src = manualStream();
    const { hub, client } = setup([fakeProvider({ id: 'ccxt', stream: src.stream, fetchTrades: (req) => trades(req, ['a', 'b']) })]);
    const a = client('a');
    hub.subscribe(a, 'f', ch({ type: 'footprint', timeframe: '1m' }));
    await settle();
    expect(ops(a)).toEqual(['subscribed', 'footprint']);
    expect(a.got[0]).toMatchObject({ id: 'f', provider: 'ccxt', transport: 'push', topic: expect.stringContaining('footprint:1m') });
    expect(footprints(a)[0]).toMatchObject({ seq: 1, snapshot: true, data: { timeframe: '1m', bars: [{ trades: 2, levels: [[1, 0, 2]] }] } });

    // The trades widget next to it reads the same source.
    hub.subscribe(client('b'), 't', ch({ type: 'trades' }));
    const live = trades(inst, ['c', 'd', 'e', 'g']);
    src.push({ type: 'trades', data: { ...live, trades: live.trades.slice(2) } });
    await settle();
    expect(src.opened).toBe(1);
    const late = client('late');
    hub.subscribe(late, 'l', ch({ type: 'footprint', timeframe: '1m' }));
    const seq = footprints(a).at(-1)!.seq;
    expect(footprints(late)).toMatchObject([{ seq, snapshot: true, data: { bars: [{ trades: 4 }] } }]);
    hub.resync(late, footprints(late)[0]!.topic);
    expect(footprints(late)).toHaveLength(2);
    hub.resync(late, 'nothing');
    expect(late.got.at(-1)).toMatchObject({ op: 'error', fatal: false });
    hub.close();
    await tick();
    expect(src.closed).toBe(1);
  });

  it('charges for the footprint, not for what the server reads for it', async () => {
    const src = manualStream();
    const asked: string[] = [];
    const { hub, client } = setup([fakeProvider({ id: 'ccxt', stream: src.stream })], {
      usage: (c, channel) => {
        asked.push(`${c.id} ${channel.type}`);
        return undefined;
      },
    });
    hub.subscribe(client('a'), 'f', ch({ type: 'footprint', timeframe: '5s' }));
    hub.watch(ch({ type: 'ticker' }), () => undefined);
    await settle();
    expect(asked).toEqual(['a footprint']);
    hub.close();
  });

  it('ends with the trades behind it', async () => {
    const src = manualStream();
    const { hub, client } = setup([
      fakeProvider({
        id: 'ccxt',
        stream: src.stream,
        onFetch: () => {
          throw ContractError.of('BAD_SYMBOL', 'not listed');
        },
      }),
    ]);
    const a = client('a');
    hub.subscribe(a, 'f', ch({ type: 'footprint', timeframe: '1m' }));
    src.push(ContractError.of('BAD_SYMBOL', 'not listed'));
    await settle();
    expect(a.got).toMatchObject([{ op: 'error', id: 'f', fatal: true, error: { code: 'BAD_SYMBOL' } }]);
    expect(hub.stats()).toEqual({ topics: 0, clients: 0 });
  });
});

describe('StreamHub, pull and failover', () => {
  it('polls at the interval and sends only new trades', async () => {
    let round = 0;
    const p = fakeProvider({
      id: 'poll',
      capabilities: caps({ data: { trades: { fetch: true, stream: 'pull' } } }),
      fetchTrades: (req) => trades(req, round++ === 0 ? ['1', '2'] : ['2', '3']),
    });
    const { hub, client, sleep } = setup([p]);
    const a = client('a');
    hub.subscribe(a, 't', ch({ type: 'trades' }));
    await tick();
    expect(sleep.waits()).toEqual([1000]);
    await sleep.release();
    const ids = a.got.filter((m) => m.op === 'trades').map((m) => (m as { data: { trades: Array<{ id: string }> } }).data.trades.map((t) => t.id));
    expect(ids).toEqual([['1', '2'], ['3']]);
  });

  it('fails over to the next provider, announces it and restarts the book', async () => {
    const src = manualStream();
    const first = fakeProvider({ id: 'first', priority: 1, stream: src.stream });
    const second = fakeProvider({
      id: 'second',
      priority: 2,
      capabilities: caps({ data: { orderbook: { fetch: true, stream: 'pull' } } }),
      fetchBook: (req) => book(req, [[200, 1]]),
    });
    const { hub, client } = setup([first, second]);
    const a = client('a');
    hub.subscribe(a, 'b', ch());
    await tick();
    src.push({ type: 'orderbook', data: book(inst, [[100, 1]]) });
    await tick();
    src.push(ContractError.of('UPSTREAM_UNAVAILABLE', 'socket closed'));
    await tick();
    expect(ops(a)).toEqual(['subscribed', 'book_snapshot', 'status', 'book_snapshot']);
    expect(a.got[2]).toMatchObject({ op: 'status', state: 'live', provider: 'second' });
    expect(a.got[3]).toMatchObject({ seq: 1, data: { bids: [[200, 1]] } });
  });

  it('every provider down: retry with a growing pause, then live again', async () => {
    let fail = true;
    const p = fakeProvider({
      id: 'only',
      capabilities: caps({ data: { ticker: { fetch: true, stream: 'pull' } } }),
      onFetch: () => {
        if (fail) throw ContractError.of('TIMEOUT', 'slow');
      },
    });
    const { hub, client, sleep } = setup([p]);
    const a = client('a');
    hub.subscribe(a, 'k', ch({ type: 'ticker' }));
    await tick();
    expect(a.got[0]).toMatchObject({ op: 'status', state: 'retrying', retry_in_ms: 1000, error: { code: 'TIMEOUT' } });
    await sleep.release();
    expect(a.got[1]).toMatchObject({ op: 'status', retry_in_ms: 2000 });
    fail = false;
    await sleep.release();
    expect(ops(a).slice(2)).toEqual(['subscribed', 'status', 'ticker']);
  });

  it('waits as long as the exchange asks', async () => {
    const p = fakeProvider({
      id: 'only',
      capabilities: caps({ data: { ticker: { fetch: true, stream: 'pull' } } }),
      onFetch: () => {
        throw ContractError.of('RATE_LIMITED', 'busy', { retry_after_ms: 30_000 });
      },
    });
    const { hub, client } = setup([p]);
    const a = client('a');
    hub.subscribe(a, 'k', ch({ type: 'ticker' }));
    await tick();
    expect(a.got[0]).toMatchObject({ op: 'status', state: 'retrying', retry_in_ms: 30_000, error: { code: 'RATE_LIMITED' } });
  });

  it('a symbol nobody lists ends the topic for good', async () => {
    const p = fakeProvider({
      id: 'only',
      capabilities: caps({ data: { ticker: { fetch: true, stream: 'pull' } } }),
      onFetch: () => {
        throw Object.assign(new Error('x'), { name: 'BadSymbol' });
      },
    });
    const { hub, client } = setup([p]);
    const a = client('a');
    hub.subscribe(a, 'k', ch({ type: 'ticker', symbol: 'NOPE/USDT' }));
    await tick();
    // Before any data the client knows its request, not the topic: the answer carries the id.
    expect(a.got).toEqual([expect.objectContaining({ op: 'error', id: 'k', fatal: true, error: expect.objectContaining({ code: 'BAD_SYMBOL' }) })]);
    expect(hub.stats()).toEqual({ topics: 0, clients: 0 });
  });
});

describe('StreamHub, refusals and metering', () => {
  it('refuses a duplicate, an unknown provider and a topic over the limit', () => {
    const { hub, client } = setup([fakeProvider({ id: 'ccxt', stream: manualStream().stream })]);
    const a = client('a');
    hub.subscribe(a, '1', ch());
    hub.subscribe(a, '2', ch());
    hub.subscribe(a, '3', ch({ provider: 'nope' }));
    const errors = a.got.filter((m) => m.op === 'error').map((m) => (m as { id?: string; error: { code: string } }).id + ':' + (m as { error: { code: string } }).error.code);
    expect(errors).toEqual(['2:CONFLICT', '3:NOT_FOUND']);
  });

  it('meters each subscriber: paused until data, a publication per message, closed on leave', async () => {
    const events: string[] = [];
    const src = manualStream();
    const { hub, client } = setup([fakeProvider({ id: 'ccxt', stream: src.stream })], {
      usage: () => ({
        pause: () => events.push('pause'),
        resume: () => events.push('resume'),
        publication: () => events.push('pub'),
        close: () => events.push('close'),
      }),
    });
    const a = client('a');
    hub.subscribe(a, 'k', ch({ type: 'ticker' }));
    await tick();
    src.push({ type: 'ticker', data: ticker(inst) });
    await tick();
    hub.drop(a);
    expect(events).toEqual(['pause', 'resume', 'pub', 'close']);
  });

  it('a refused metering stops the subscription before it starts', () => {
    const { hub, client } = setup([fakeProvider({ id: 'ccxt', stream: manualStream().stream })], {
      usage: () => {
        throw ContractError.of('FORBIDDEN', 'billing identity required');
      },
    });
    const a = client('a');
    hub.subscribe(a, 'k', ch());
    expect(a.got).toEqual([expect.objectContaining({ op: 'error', id: 'k', error: expect.objectContaining({ code: 'FORBIDDEN' }) })]);
    expect(hub.stats().topics).toBe(0);
  });
});

describe('StreamHub, back to the better provider', () => {
  /** Both providers push by hand; the topic has moved to the second one. */
  async function onStandIn(error: Error = ContractError.of('UPSTREAM_UNAVAILABLE', 'socket closed')) {
    const [one, two] = [manualStream(), manualStream()];
    const s = setup([fakeProvider({ id: 'one', priority: 1, stream: one.stream }), fakeProvider({ id: 'two', priority: 2, stream: two.stream })]);
    const a = s.client('a');
    s.hub.subscribe(a, 'b', ch());
    await tick();
    one.push(error);
    await tick();
    two.push({ type: 'orderbook', data: book(inst, [[200, 1]]) });
    await tick();
    expect(a.got[0]).toMatchObject({ op: 'subscribed', provider: 'two' });
    a.got.length = 0;
    return { ...s, a, one, two };
  }

  it('takes it once it delivers again, and stops the stand-in', async () => {
    const { a, one, two, sleep, hub } = await onStandIn();
    expect(sleep.waits()).toEqual([60_000]);
    await sleep.release();
    expect([one.opened, one.closed, two.closed]).toEqual([2, 1, 0]);
    // Open but silent: the stand-in goes on.
    two.push({ type: 'orderbook', data: book(inst, [[201, 1]]) });
    await tick();
    expect(ops(a)).toEqual(['book_delta']);
    one.push({ type: 'orderbook', data: book(inst, [[100, 1]]) });
    await tick();
    one.push({ type: 'orderbook', data: book(inst, [[100, 2]]) });
    await tick();
    expect(ops(a)).toEqual(['book_delta', 'status', 'book_snapshot', 'book_delta']);
    expect(a.got[1]).toMatchObject({ state: 'live', provider: 'one' });
    expect(a.got[2]).toMatchObject({ data: { bids: [[100, 1]] } });
    expect([one.opened, one.closed, two.closed]).toEqual([2, 1, 1]);
    expect(sleep.waits()).toEqual([]);
    hub.drop(a);
    await tick();
    expect(one.closed).toBe(2);
  });

  it('one that fails again is asked again later', async () => {
    const { a, one, sleep, registry } = await onStandIn();
    await sleep.release();
    one.push(ContractError.of('TIMEOUT', 'slow'));
    await tick();
    expect(registry.health.of('one', 'binance').consecutive_failures).toBe(2);
    expect(a.got).toEqual([]);
    expect(sleep.waits()).toEqual([60_000]);
  });

  it('one that does not carry the symbol is left alone', async () => {
    const { sleep } = await onStandIn(ContractError.of('BAD_SYMBOL', 'not here'));
    expect(sleep.waits()).toEqual([]);
  });

  it('everything stops with the last reader, the attempt included', async () => {
    const { a, one, two, sleep, hub } = await onStandIn();
    await sleep.release();
    hub.drop(a);
    await tick();
    expect([one.opened, one.closed]).toEqual([2, 2]);
    expect([two.opened, two.closed]).toEqual([1, 1]);
  });
});

describe('StreamHub, provider removal', () => {
  it('ends an open topic with NO_PROVIDER when no other provider serves it, and a new one works after re-register', async () => {
    const removed = new AbortController();
    const src = manualStream();
    const providers: MarketProvider[] = [fakeProvider({ id: 'mod', priority: 1, stream: src.stream, removed: removed.signal })];
    const { hub, client, registry } = setup(providers);
    const a = client('a');
    hub.subscribe(a, 'r', ch({ type: 'ticker' }));
    await tick();
    src.push({ type: 'ticker', data: ticker(inst) });
    await tick();
    expect(ops(a)).toEqual(['subscribed', 'ticker']);

    removed.abort();
    await tick();
    expect(a.got.at(-1)).toMatchObject({ op: 'error', fatal: true, error: { code: 'NO_PROVIDER' } });
    expect(src.closed).toBe(1);
    expect(hub.stats()).toEqual({ topics: 0, clients: 0 });
    expect(registry.health.isDown('mod', inst.exchange)).toBe(false);

    const again = new AbortController();
    const next = manualStream();
    providers.push(fakeProvider({ id: 'mod', priority: 1, stream: next.stream, removed: again.signal }));
    const b = client('b');
    hub.subscribe(b, 'r2', ch({ type: 'ticker' }));
    await tick();
    next.push({ type: 'ticker', data: ticker(inst, 2) });
    await tick();
    expect(b.got).toMatchObject([{ op: 'subscribed', provider: 'mod' }, { op: 'ticker', data: { last: 2 } }]);
    hub.close();
    await tick();
  });

  it('moves an open topic to another provider that serves the exchange', async () => {
    const removed = new AbortController();
    const first = manualStream();
    const second = manualStream();
    const providers: MarketProvider[] = [
      fakeProvider({ id: 'mod', priority: 1, stream: first.stream, removed: removed.signal }),
      fakeProvider({ id: 'builtin', priority: 2, stream: second.stream }),
    ];
    const { hub, client, registry } = setup(providers);
    const a = client('a');
    hub.subscribe(a, 'r', ch({ type: 'ticker' }));
    await tick();
    first.push({ type: 'ticker', data: ticker(inst, 1) });
    await tick();
    expect(a.got[0]).toMatchObject({ op: 'subscribed', provider: 'mod' });

    removed.abort();
    await tick();
    expect(first.closed).toBe(1);
    second.push({ type: 'ticker', data: ticker(inst, 2) });
    await tick();
    expect(a.got).toMatchObject([
      { op: 'subscribed', provider: 'mod' },
      { op: 'ticker', data: { last: 1 } },
      { op: 'status', state: 'live', provider: 'builtin' },
      { op: 'ticker', data: { last: 2 } },
    ]);
    expect(registry.health.isDown('mod', inst.exchange)).toBe(false);
    hub.close();
    await tick();
  });
});
