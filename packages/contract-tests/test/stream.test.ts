/** The WebSocket at /api/v2/stream: sign-in, topics, the order book sequence and the limits. */

import { afterEach, describe, expect, it } from 'bun:test';
import { CONTRACT_VERSION, topicOf, type StreamChannel } from '@profitmaker/types/contract';
import { send, StreamClient, target, tokenOf } from '../src/client';

const open: StreamClient[] = [];
const connect = async (as?: 'alice' | 'bob' | 'api') => {
  const client = as ? await StreamClient.signedIn(as) : await StreamClient.open();
  open.push(client);
  return client;
};
afterEach(() => {
  for (const c of open.splice(0)) c.close();
});

const channel = (type: StreamChannel['type'], extra: Partial<StreamChannel> = {}): StreamChannel =>
  ({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type, ...extra }) as StreamChannel;

async function subscribe(client: StreamClient, ch: StreamChannel) {
  const id = client.id();
  client.send({ op: 'subscribe', id, channel: ch });
  return client.next('subscribed', (m) => m.id === id);
}

describe('connection', () => {
  it('greets with its release, its contract and an id of its own', async () => {
    const [a, b] = [await connect(), await connect()];
    const [one, two] = [await a.next('hello'), await b.next('hello')];
    expect(one.contract_version).toBe(CONTRACT_VERSION);
    expect(one.connection_id).not.toBe(two.connection_id);
  });

  it('is only a WebSocket', async () => {
    expect((await send('nobody', '/api/v2/stream')).status).toBe(426);
  });

  it('is closed to a page of another site', async () => {
    const res = await send('nobody', '/api/v2/stream', { headers: { origin: 'https://evil.example' } });
    expect(res.status).toBe(403);
  });

  it('answers a ping', async () => {
    const c = await connect();
    c.send({ op: 'ping', id: 'p1' });
    await c.next('pong', (m) => m.id === 'p1');
  });

  it('survives a message it cannot read', async () => {
    const c = await connect();
    for (const bad of ['{"op":', '[]', '{"op":"dance"}', '{"op":"subscribe","id":"x"}']) {
      const from = c.messages.length;
      c.send(bad);
      expect(await c.next('error', undefined, { from })).toMatchObject({ fatal: false, error: { code: 'BAD_REQUEST' } });
    }
    c.send({ op: 'ping', id: 'alive' });
    await c.next('pong', (m) => m.id === 'alive');
  });
});

describe('sign-in', () => {
  it('names the person', async () => {
    const [a, b] = [await connect('alice'), await connect('bob')];
    expect((await a.next('authenticated')).user_id).not.toBe((await b.next('authenticated')).user_id);
  });

  it('ends the connection on a bad token', async () => {
    const c = await connect();
    c.send({ op: 'auth', token: 'not-a-token' });
    expect(await c.next('error')).toMatchObject({ fatal: true, error: { code: 'UNAUTHORIZED' } });
    expect((await c.closed).code).toBe(4401);
  });

  it('keeps the person it has when another one, or a bad token, comes later', async () => {
    const c = await connect('alice');
    c.send({ op: 'auth', token: tokenOf('bob')! });
    expect(await c.next('error')).toMatchObject({ fatal: false, error: { code: 'CONFLICT' } });
    const from = c.messages.length;
    c.send({ op: 'auth', token: 'not-a-token' });
    expect(await c.next('error', undefined, { from })).toMatchObject({ fatal: false, error: { code: 'UNAUTHORIZED' } });
    expect(await c.command('dashboards.list')).toMatchObject({ ok: true });
  });

  it('is needed for commands and not for market data', async () => {
    const c = await connect();
    expect(await c.command('dashboards.list')).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
    await subscribe(c, channel('ticker'));
  });
});

describe('commands', () => {
  it('answer over the socket as over HTTP', async () => {
    const c = await connect('alice');
    expect(await c.command('dashboards.list')).toMatchObject({ ok: true, result: { dashboards: expect.any(Array) } });
    expect(await c.command('nope.nope')).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await c.command('dashboards.create', {})).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
  });
});

describe('topics', () => {
  it('carry the ticker, trades, candles and the footprint of an instrument', async () => {
    const c = await connect();
    const ticker = await subscribe(c, channel('ticker'));
    expect(ticker.topic).toBe(topicOf(channel('ticker')));
    expect((await c.next('ticker', (m) => m.topic === ticker.topic)).data).toMatchObject({ exchange: 'binance', symbol: 'BTC/USDT' });

    const trades = await subscribe(c, channel('trades'));
    const batch = await c.next('trades', (m) => m.topic === trades.topic);
    expect(JSON.stringify(batch.data)).toContain('ts_us');

    const candles = await subscribe(c, channel('candles', { timeframe: '1m' }));
    await c.next('candles', (m) => m.topic === candles.topic);
    const footprint = await subscribe(c, channel('footprint', { timeframe: '1m' }));
    expect((await c.next('footprint', (m) => m.topic === footprint.topic)).snapshot).toBe(true);
  });

  it('stop when the page leaves', async () => {
    const c = await connect();
    const { topic } = await subscribe(c, channel('ticker'));
    await c.next('ticker', (m) => m.topic === topic);
    c.send({ op: 'unsubscribe', topic });
    await c.next('unsubscribed', (m) => m.topic === topic);
    const from = c.messages.length;
    await Bun.sleep(1500);
    expect(c.messages.slice(from).filter((m) => m.op === 'ticker')).toEqual([]);
  });

  it('refuse candles without a timeframe and an unknown provider', async () => {
    const c = await connect();
    c.send({ op: 'subscribe', id: 'no-tf', channel: channel('candles') });
    expect(await c.next('error')).toMatchObject({ fatal: false, error: { code: 'BAD_REQUEST' } });
    c.send({ op: 'subscribe', id: 'no-provider', channel: channel('ticker', { provider: 'nope' }) });
    // Fatal for the subscription, not for the connection.
    expect(await c.next('error', (m) => m.id === 'no-provider')).toMatchObject({ fatal: true });
    c.send({ op: 'ping', id: 'alive' });
    await c.next('pong', (m) => m.id === 'alive');
  });

  it('are at most fifty for one connection', async () => {
    const c = await connect();
    for (let i = 0; i < 51; i++) c.send({ op: 'subscribe', id: `t${i}`, channel: channel('ticker', { symbol: `C${i}/USDT` }) });
    expect(await c.next('error', (m) => m.id === 't50')).toMatchObject({ fatal: true });
    expect(c.messages.some((m) => m.op === 'subscribed' && m.id === 't50')).toBe(false);
  });
});

describe('order book', () => {
  /** The book a page keeps: a snapshot with the deltas on it. */
  type Side = Map<number, number>;
  const side = (levels: ReadonlyArray<readonly [number, number]>): Side => new Map(levels.map(([p, a]) => [p, a]));
  const merge = (to: Side, levels: ReadonlyArray<readonly [number, number]>) => {
    for (const [price, amount] of levels) {
      if (amount === 0) to.delete(price);
      else to.set(price, amount);
    }
  };

  it('is a snapshot and then deltas without a gap, never crossed', async () => {
    const c = await connect();
    const { topic } = await subscribe(c, channel('orderbook'));
    const snapshot = await c.next('book_snapshot', (m) => m.topic === topic);
    const [bids, asks] = [side(snapshot.data.bids), side(snapshot.data.asks)];
    let seq = snapshot.seq;
    for (let i = 0; i < 5; i++) {
      const { data } = await c.next('book_delta', (m) => m.topic === topic && m.data.seq > seq);
      expect(data.seq).toBe(seq + 1);
      seq = data.seq;
      merge(bids, data.bids);
      merge(asks, data.asks);
      expect(Math.max(...bids.keys())).toBeLessThan(Math.min(...asks.keys()));
    }
  });

  it('is sent whole again to a page that lost its place', async () => {
    const c = await connect();
    const { topic } = await subscribe(c, channel('orderbook'));
    const first = await c.next('book_snapshot', (m) => m.topic === topic);
    const from = c.messages.length;
    c.send({ op: 'resync', topic });
    const again = await c.next('book_snapshot', (m) => m.topic === topic, { from });
    expect(again.seq).toBeGreaterThanOrEqual(first.seq);
  });

  it('starts whole for a second page on the same topic', async () => {
    const [a, b] = [await connect(), await connect()];
    const { topic } = await subscribe(a, channel('orderbook'));
    await a.next('book_delta', (m) => m.topic === topic);
    await subscribe(b, channel('orderbook'));
    const snapshot = await b.next('book_snapshot', (m) => m.topic === topic);
    const delta = await b.next('book_delta', (m) => m.topic === topic && m.data.seq > snapshot.seq);
    expect(delta.data.seq).toBe(snapshot.seq + 1);
  });
});

it('the suite talks to the server it was pointed at', () => {
  expect(target().url).toStartWith('http');
});
