import { describe, expect, test } from 'bun:test';
import {
  asTsUs,
  candlesSchema,
  clientMessageSchema,
  errorBody,
  exchangeAccountSchema,
  HTTP_STATUS_BY_ERROR,
  ERROR_CODES,
  FOOTPRINT_TIMEFRAMES,
  footprintSchema,
  footprintTimeframeUs,
  msFromUs,
  orderBookDeltaSchema,
  orderBookSchema,
  ordersChannelSchema,
  ordersTopicOf,
  providerCapabilitiesSchema,
  runtimeInfoSchema,
  serverMessageSchema,
  streamChannelSchema,
  tickerSchema,
  topicOf,
  tradesSchema,
  usFromIso,
  usFromMs,
  type TsUs,
} from '../src/contract';
import { renderContract } from '../scripts/contracts';

const T = usFromMs(1_766_145_600_000);
const btc = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;

describe('time', () => {
  test('ms to µs and back', () => {
    expect(usFromMs(1_766_145_600_123)).toBe(asTsUs(1_766_145_600_123_000));
    // An ISO time keeps the microseconds its source wrote.
    expect(usFromIso('2025-12-19T12:00:00.123456Z')).toBe(asTsUs(1_766_145_600_123_456));
    expect(usFromIso('2025-12-19T14:00:00+02:00')).toBe(asTsUs(1_766_145_600_000_000));
    expect(usFromIso('yesterday')).toBeNull();
    expect(msFromUs(asTsUs(1_766_145_600_123_999))).toBe(1_766_145_600_123);
  });

  test('a fractional or negative µs value is refused', () => {
    expect(() => asTsUs(1.5)).toThrow(RangeError);
    expect(() => asTsUs(-1)).toThrow(RangeError);
    expect(tickerSchema.safeParse({ ...btc, ts_us: 1.5, ts_precision: 'ms', bid: 1, ask: 2, last: 1 }).success).toBe(false);
  });

  test('a plain number does not type-check as TsUs', () => {
    // @ts-expect-error a millisecond number must go through usFromMs
    const wrong: TsUs = 1_766_145_600_000;
    expect(wrong).toBeGreaterThan(0);
  });
});

describe('market data', () => {
  test('ticker with nulls for an empty book', () => {
    const r = tickerSchema.safeParse({ ...btc, ts_us: T, ts_precision: 'ms', bid: null, ask: null, last: 100 });
    expect(r.success).toBe(true);
  });

  test('order book levels are [price, amount] with amount >= 0', () => {
    const book = { ...btc, ts_us: T, ts_precision: 'ms', bids: [[100, 1]], asks: [[101, 2]] };
    expect(orderBookSchema.safeParse(book).success).toBe(true);
    expect(orderBookSchema.safeParse({ ...book, bids: [[100, -1]] }).success).toBe(false);
    expect(orderBookSchema.safeParse({ ...book, bids: [[100]] }).success).toBe(false);
  });

  test('a delta removes a level with amount 0 and needs seq', () => {
    const delta = { ...btc, ts_us: T, ts_precision: 'us', seq: 7, bids: [[100, 0]], asks: [] };
    expect(orderBookDeltaSchema.safeParse(delta).success).toBe(true);
    const { seq: _seq, ...noSeq } = delta;
    expect(orderBookDeltaSchema.safeParse(noSeq).success).toBe(false);
  });

  test('trades and candles', () => {
    expect(
      tradesSchema.safeParse({ ...btc, ts_precision: 'ms', trades: [{ id: '1', ts_us: T, price: 1, amount: 2, side: 'buy' }] }).success,
    ).toBe(true);
    expect(
      tradesSchema.safeParse({ ...btc, ts_precision: 'ms', trades: [{ id: '', ts_us: T, price: 1, amount: 2, side: 'buy' }] }).success,
    ).toBe(false);
    expect(
      candlesSchema.safeParse({
        ...btc,
        timeframe: '1m',
        ts_precision: 'ms',
        candles: [{ ts_us: T, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }],
      }).success,
    ).toBe(true);
    expect(candlesSchema.safeParse({ ...btc, timeframe: '7m', ts_precision: 'ms', candles: [] }).success).toBe(false);
  });

  test('an unknown market is refused', () => {
    expect(tickerSchema.safeParse({ ...btc, market: 'swap', ts_us: T, ts_precision: 'ms', bid: 1, ask: 2, last: 1 }).success).toBe(false);
  });
});

describe('stream', () => {
  test('candles need a timeframe', () => {
    expect(streamChannelSchema.safeParse({ ...btc, type: 'candles' }).success).toBe(false);
    expect(streamChannelSchema.safeParse({ ...btc, type: 'candles', timeframe: '1m' }).success).toBe(true);
  });

  test('a footprint needs a timeframe of its own list', () => {
    expect(streamChannelSchema.safeParse({ ...btc, type: 'footprint' }).success).toBe(false);
    expect(streamChannelSchema.safeParse({ ...btc, type: 'footprint', timeframe: '5s' }).success).toBe(true);
    expect(streamChannelSchema.safeParse({ ...btc, type: 'footprint', timeframe: '1h' }).success).toBe(false);
    // …and candles keep theirs.
    expect(streamChannelSchema.safeParse({ ...btc, type: 'candles', timeframe: '5s' }).success).toBe(false);
    expect(FOOTPRINT_TIMEFRAMES.map(footprintTimeframeUs)).toEqual([5_000_000, 15_000_000, 30_000_000, 60_000_000, 300_000_000]);
  });

  test('topic names the provider, auto when unpinned, and the timeframe only for candles and a footprint', () => {
    expect(topicOf({ ...btc, type: 'trades' })).toBe('auto:binance:spot:BTC/USDT:trades:');
    expect(topicOf({ ...btc, type: 'trades', timeframe: '1m', provider: 'ccxt' })).toBe('ccxt:binance:spot:BTC/USDT:trades:');
    expect(topicOf({ ...btc, type: 'candles', timeframe: '5m' })).toBe('auto:binance:spot:BTC/USDT:candles:5m');
    expect(topicOf({ ...btc, type: 'footprint', timeframe: '15s' })).toBe('auto:binance:spot:BTC/USDT:footprint:15s');
  });

  test('a footprint: levels are [price, sold into the bid, bought from the ask]', () => {
    const data = {
      ...btc,
      timeframe: '1m',
      ts_precision: 'ms',
      price_step: 1,
      since_us: T,
      bars: [{ ts_us: T, open: 100, high: 101, low: 100, close: 101, trades: 2, levels: [[100, 0.5, 0], [101, 0, 2]] }],
    };
    expect(footprintSchema.safeParse(data).success).toBe(true);
    expect(footprintSchema.safeParse({ ...data, price_step: null, since_us: null, bars: [] }).success).toBe(true);
    expect(footprintSchema.safeParse({ ...data, bars: [{ ...data.bars[0], levels: [[100, 0.5]] }] }).success).toBe(false);
    const topic = 'auto:binance:spot:BTC/USDT:footprint:1m';
    expect(serverMessageSchema.safeParse({ op: 'footprint', topic, seq: 1, snapshot: true, data }).success).toBe(true);
    expect(serverMessageSchema.safeParse({ op: 'footprint', topic, snapshot: true, data }).success).toBe(false);
  });

  test('client messages', () => {
    expect(clientMessageSchema.safeParse({ op: 'subscribe', id: 'a', channel: { ...btc, type: 'orderbook' } }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ op: 'subscribe', id: 'a', channel: { ...btc, type: 'balance' } }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ op: 'shutdown' }).success).toBe(false);
    const candles = clientMessageSchema.safeParse({ op: 'subscribe', id: 'a', channel: { ...btc, type: 'candles' } });
    expect(candles.error?.issues[0]?.message).toBe('candles need a timeframe');
  });

  test('the orders of an account: of a symbol or of all', () => {
    const { symbol, ...venue } = btc;
    const channel = { ...venue, type: 'orders', account_id: 'env:main' } as const;
    expect(clientMessageSchema.safeParse({ op: 'subscribe', id: 'a', channel }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ op: 'subscribe', id: 'a', channel: { ...venue, type: 'orders' } }).success).toBe(false);
    expect(ordersTopicOf(ordersChannelSchema.parse(channel))).toBe('account:env:main:binance:spot::orders');
    expect(ordersTopicOf({ ...channel, symbol })).toBe('account:env:main:binance:spot:BTC/USDT:orders');
    const message = { op: 'orders', topic: ordersTopicOf(channel), snapshot: true, data: { account_id: 'env:main', orders: [] } };
    expect(serverMessageSchema.safeParse(message).success).toBe(true);
  });

  test('server messages', () => {
    const msg = {
      op: 'book_snapshot',
      topic: 'auto:binance:spot:BTC/USDT:orderbook:',
      seq: 0,
      data: { ...btc, ts_us: T, ts_precision: 'ms', bids: [], asks: [] },
    };
    expect(serverMessageSchema.safeParse(msg).success).toBe(true);
    expect(
      serverMessageSchema.safeParse({ op: 'error', error: errorBody('NO_PROVIDER', 'none'), fatal: true }).success,
    ).toBe(true);
  });
});

describe('errors, providers, runtime', () => {
  test('every error code has an HTTP status and retryable is derived from the code', () => {
    for (const code of ERROR_CODES) expect(HTTP_STATUS_BY_ERROR[code]).toBeGreaterThanOrEqual(400);
    expect(errorBody('RATE_LIMITED', 'slow down').retryable).toBe(true);
    expect(errorBody('BAD_SYMBOL', 'no such pair').retryable).toBe(false);
  });

  test('capabilities list data types with fetch and stream support', () => {
    expect(
      providerCapabilitiesSchema.safeParse({
        exchanges: '*',
        markets: ['spot', 'futures'],
        data: { ticker: { fetch: true, stream: 'push' }, balances: { fetch: true, stream: null } },
        trading: true,
      }).success,
    ).toBe(true);
    expect(
      providerCapabilitiesSchema.safeParse({ exchanges: '*', markets: [], data: { volume: { fetch: true, stream: null } }, trading: false })
        .success,
    ).toBe(false);
  });

  test('runtime info', () => {
    expect(
      runtimeInfoSchema.safeParse({
        mode: 'cloud',
        version: '3.16.0',
        contract: { version: '1.0.0', major: 1 },
        demo: false,
        features: { agent_dock: false, local_files: false, keychain: false, sso: true, stream_v2: true },
      }).success,
    ).toBe(true);
  });

  test('exchange account reports optional sandbox flag without leaking keys (#505)', () => {
    const base = { id: 'db:1', exchange: 'binance', label: 'Sandbox', read_only: false, access_level: null, shared: false };
    expect(exchangeAccountSchema.parse({ ...base, sandbox: true })).toMatchObject({ id: 'db:1', sandbox: true });
    expect(exchangeAccountSchema.parse(base)).not.toHaveProperty('sandbox');
    expect(exchangeAccountSchema.safeParse({ ...base, sandbox: 'yes' }).success).toBe(false);
  });
});

describe('JSON Schema copy', () => {
  test('every schema with an id is written, with relative refs', () => {
    const files = renderContract();
    expect(files.has('Ticker.schema.json')).toBe(true);
    expect(files.has('StreamServerMessage.schema.json')).toBe(true);
    const trades = JSON.parse(files.get('Trades.schema.json')!);
    expect(trades.properties.trades.items.$ref).toBe('Trade.schema.json');
    const index = JSON.parse(files.get('index.json')!);
    expect(index.schemas.length).toBe(files.size - 2);
    const catalog = JSON.parse(files.get('commands.json')!);
    expect(catalog.commands.find((c: { name: string }) => c.name === 'widgets.move').input.required).toEqual(['widget_id', 'x', 'y']);
  });
});
