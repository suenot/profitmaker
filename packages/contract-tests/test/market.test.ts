/** Market data over HTTP. The checks are about shape, order and time, so any source of prices can stand behind the server. */

import { describe, expect, it } from 'bun:test';
import {
  candlesSchema,
  exchangesSchema,
  footprintSchema,
  futuresStatsSchema,
  marketInfoSchema,
  orderBookSchema,
  symbolsSchema,
  tickerSchema,
  tradesSchema,
} from '@profitmaker/types/contract';
import { expectError, get, run, send } from '../src/client';

const SPOT = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;
const FUTURES = { exchange: 'binance', market: 'futures', symbol: 'BTC/USDT:USDT' } as const;
const MINUTE_US = 60_000_000;
const DAY_US = 86_400_000_000;

const ascending = (values: number[]) => values.every((v, i) => i === 0 || values[i - 1]! <= v);

/** A time in microseconds, not in milliseconds or seconds. */
function expectRecent(tsUs: number, withinUs = DAY_US) {
  const now = Date.now() * 1000;
  expect(tsUs).toBeGreaterThan(now - withinUs);
  expect(tsUs).toBeLessThan(now + MINUTE_US);
}

describe('catalog', () => {
  it('lists exchanges and the symbols of one', async () => {
    const { exchanges } = await get(exchangesSchema, '/api/v2/market/exchanges');
    expect(JSON.stringify(exchanges)).toContain('"binance"');
    const spot = await get(symbolsSchema, '/api/v2/market/symbols', { exchange: 'binance', market: 'spot' });
    expect(JSON.stringify(spot)).toContain('"BTC/USDT"');
    const futures = await get(symbolsSchema, '/api/v2/market/symbols', { exchange: 'binance', market: 'futures' });
    expect(JSON.stringify(futures)).toContain('"BTC/USDT:USDT"');
  });

  it('gives the trading rules of a symbol, the same as the command', async () => {
    const spot = await get(marketInfoSchema, '/api/v2/market/info', SPOT);
    expect(spot).toMatchObject({ ...SPOT, base: 'BTC', quote: 'USDT', active: true, contract: false });
    expect(spot.price_step).toBeGreaterThan(0);
    expect(spot.amount_step).toBeGreaterThan(0);
    expect(await run('api', 'market.info', SPOT)).toEqual(spot);
    expect(await get(marketInfoSchema, '/api/v2/market/info', FUTURES)).toMatchObject({ ...FUTURES, contract: true });
  });
});

describe('prices', () => {
  it('ticker: the bid is under the ask and the time is now', async () => {
    for (const instrument of [SPOT, FUTURES]) {
      const t = await get(tickerSchema, '/api/v2/market/ticker', instrument);
      expect(t).toMatchObject(instrument);
      expect(t.bid!).toBeLessThan(t.ask!);
      expect(t.last!).toBeGreaterThan(0);
      expectRecent(t.ts_us);
    }
  });

  it('order book: best first on both sides, no crossed levels, no more than asked', async () => {
    const book = await get(orderBookSchema, '/api/v2/market/orderbook', { ...SPOT, limit: 10 });
    const [bids, asks] = [book.bids.map(([p]) => p), book.asks.map(([p]) => p)];
    expect(bids.length).toBeGreaterThan(0);
    expect(bids.length).toBeLessThanOrEqual(10);
    expect(asks.length).toBeLessThanOrEqual(10);
    expect(ascending([...bids].reverse())).toBe(true);
    expect(ascending(asks)).toBe(true);
    expect(bids[0]!).toBeLessThan(asks[0]!);
    expect([...book.bids, ...book.asks].every(([, amount]) => amount > 0)).toBe(true);
    expectRecent(book.ts_us);
  });

  it('trades: oldest first, each id once', async () => {
    const { trades } = await get(tradesSchema, '/api/v2/market/trades', { ...SPOT, limit: 50 });
    expect(trades.length).toBeGreaterThan(0);
    expect(trades.length).toBeLessThanOrEqual(50);
    expect(ascending(trades.map((t) => t.ts_us))).toBe(true);
    expect(new Set(trades.map((t) => t.id)).size).toBe(trades.length);
    expectRecent(trades.at(-1)!.ts_us);
  });

  it('candles: oldest first on the grid of the timeframe, high and low around open and close', async () => {
    const step = 5 * MINUTE_US;
    const { candles, timeframe } = await get(candlesSchema, '/api/v2/market/candles', { ...SPOT, timeframe: '5m', limit: 20 });
    expect(timeframe).toBe('5m');
    expect(candles.length).toBeGreaterThan(1);
    expect(candles.length).toBeLessThanOrEqual(20);
    candles.forEach((c, i) => {
      expect(c.ts_us % step).toBe(0);
      if (i > 0) expect(c.ts_us).toBeGreaterThan(candles[i - 1]!.ts_us);
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
    });
    expectRecent(candles.at(-1)!.ts_us);
  });

  it('candles since a time start there', async () => {
    const since = Math.floor((Date.now() * 1000 - 6 * 3_600_000_000) / MINUTE_US) * MINUTE_US;
    const { candles } = await get(candlesSchema, '/api/v2/market/candles', { ...SPOT, timeframe: '1m', since_us: since, limit: 10 });
    expect(candles[0]!.ts_us).toBeGreaterThanOrEqual(since);
    expect(candles[0]!.ts_us).toBeLessThan(since + 5 * MINUTE_US);
  });

  it('footprint and futures statistics answer in their shape', async () => {
    expect((await get(footprintSchema, '/api/v2/market/footprint', { ...SPOT, timeframe: '1m' })).timeframe).toBe('1m');
    await get(futuresStatsSchema, '/api/v2/market/futures-stats', FUTURES);
  });

  it('names the provider that answered', async () => {
    const res = await send('api', `/api/v2/market/ticker?${new URLSearchParams(SPOT)}`);
    const provider = res.headers.get('x-profitmaker-provider')!;
    expect(provider).toBeTruthy();
    const pinned = await send('api', `/api/v2/market/ticker?${new URLSearchParams({ ...SPOT, provider })}`);
    expect(pinned.status).toBe(200);
    expect(pinned.headers.get('x-profitmaker-provider')).toBe(provider);
  });
});

describe('refusals', () => {
  const bad: Array<[string, string, Record<string, string>]> = [
    ['no exchange', 'ticker', { symbol: 'BTC/USDT' }],
    ['no symbol', 'ticker', { exchange: 'binance' }],
    ['an unknown market', 'ticker', { ...SPOT, market: 'moon' }],
    ['an unknown timeframe', 'candles', { ...SPOT, timeframe: '7m' }],
    ['a limit of zero', 'orderbook', { ...SPOT, limit: '0' }],
    ['a limit over 1000', 'trades', { ...SPOT, limit: '1001' }],
    ['a time that is no number', 'trades', { ...SPOT, since_us: 'yesterday' }],
  ];
  it.each(bad)('%s is a bad request', async (_name, path, query) => {
    await expectError(await send('api', `/api/v2/market/${path}?${new URLSearchParams(query)}`), 'BAD_REQUEST');
  });

  it('a provider that is not there is not found', async () => {
    await expectError(await send('api', `/api/v2/market/ticker?${new URLSearchParams({ ...SPOT, provider: 'nope' })}`), 'NOT_FOUND');
  });
});
