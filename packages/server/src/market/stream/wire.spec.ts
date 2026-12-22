import { describe, expect, it } from 'vitest';
import { channelSubject, decode, inboxPrefix, precisionOf, replaySubject, Sequencer, snapshotSubject } from './wire';

const btc = { venue: 'bybit', market: 'spot', symbol: 'BTCUSDT' };
const T = 1_766_145_600_000_000;
const trade = (over: object = {}, data: object = {}) =>
  new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      ...btc,
      epoch: '1766145000000000',
      seq: '7',
      observed_at_us: String(T + 165_123),
      exchange_ts_us: String(T),
      kind: 'trade',
      data: { trade_id: 'x1', price: '45013.5', qty: '0.002', side: 'sell', ...data },
      ...over,
    }),
  );

describe('subjects', () => {
  it('name the channel, its book requests and its replays', () => {
    expect(channelSubject(btc, 'trade')).toBe('md.v1.bybit.spot.BTCUSDT.trade');
    expect(snapshotSubject(btc)).toBe('mdsnap.v1.bybit.spot.BTCUSDT');
    expect(replaySubject(btc)).toBe('mdreplay.v1.bybit.spot.BTCUSDT.trade');
  });

  it('replies come under a prefix made from the key', () => {
    expect(inboxPrefix('mk_live_abc')).toBe('_INBOX.d62daefb50662cf2');
  });
});

describe('decode', () => {
  it('reads numbers out of the decimal strings and takes the time of the exchange', () => {
    expect(decode(trade(), btc, 'trade')).toMatchObject({ seq: 7, ts_us: T, data: { trade_id: 'x1', price: 45013.5, qty: 0.002, side: 'sell' } });
  });

  it('falls back to the clock of the edge', () => {
    expect(decode(trade({ exchange_ts_us: undefined }), btc, 'trade')?.ts_us).toBe(T + 165_123);
  });

  it.each([
    ['another version', trade({ v: 2 })],
    ['another symbol', trade({ symbol: 'ETHUSDT' })],
    ['another kind', trade({ kind: 'status', data: { state: 'gap' } })],
    ['a negative price', trade({}, { price: '-1' })],
    ['a number in the exponent form', trade({}, { qty: '1e999' })],
    ['a sequence number of zero', trade({ seq: '0' })],
    ['a sequence number past exact integers', trade({ seq: '9999999999999999' })],
    ['something other than JSON', new TextEncoder().encode('{')],
  ])('drops %s', (_what, bytes) => {
    expect(decode(bytes, btc, 'trade')).toBeNull();
  });
});

describe('Sequencer', () => {
  it('tells the next message from a repeat and from a gap', () => {
    const order = new Sequencer();
    expect(order.accept('a', 5)).toBe('next');
    expect(order.accept('a', 6)).toBe('next');
    expect(order.accept('a', 6)).toBe('seen');
    expect(order.accept('a', 9)).toBe('gap');
    expect(order.accept('a', 10)).toBe('next');
    expect(order.accept('b', 1)).toBe('gap');
    expect(order.accept('b', 2)).toBe('next');
  });
});

it('precisionOf says ms only when every time is a whole millisecond', () => {
  expect(precisionOf([T, T + 1000])).toBe('ms');
  expect(precisionOf([T, T + 1])).toBe('us');
});
