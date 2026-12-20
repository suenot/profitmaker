import { describe, expect, it } from 'vitest';
import { asTsUs } from '@profitmaker/types/contract';
import {
  toLedgerEntry,
  inMarket,
  stepOf,
  toBalances,
  toCandles,
  toMarketInfo,
  toMyTrade,
  toOrder,
  toOrderBook,
  toPosition,
  toTicker,
  toTrades,
} from './normalize';

/** ccxt shapes to contract v1: the work the browser used to do (#214). */

const req = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;
const NOW = asTsUs(1_766_145_600_000_000);

describe('ticker', () => {
  it('maps ccxt fields, keeps the requested symbol and turns ms into µs', () => {
    const t = toTicker({ symbol: 'BTCUSDT', timestamp: 1_766_145_600_123, bid: 1, ask: 2, last: 1.5, percentage: -2.5, baseVolume: '10' }, req, NOW);
    expect(t).toMatchObject({ symbol: 'BTC/USDT', ts_us: 1_766_145_600_123_000, ts_precision: 'ms', bid: 1, ask: 2, last: 1.5, change_24h_pct: -2.5, volume_24h_base: 10 });
  });

  it('missing prices are null, a missing time is now, last falls back to close', () => {
    const t = toTicker({ close: 7, bid: undefined, ask: Number.NaN }, req, NOW);
    expect(t).toMatchObject({ bid: null, ask: null, last: 7, ts_us: NOW });
  });
});

describe('order book', () => {
  it('keeps [price, amount] levels, drops broken ones and cuts to the depth', () => {
    const b = toOrderBook({ timestamp: 1, bids: [[3, 1], [2, 'x'], [1, 2]], asks: [[4, 1], [5, -1], [6, 1]] }, req, NOW, 2);
    expect(b.bids).toEqual([[3, 1], [1, 2]]);
    expect(b.asks).toEqual([[4, 1], [6, 1]]);
  });
});

describe('trades', () => {
  it('sorts oldest first, builds an id when the exchange gave none and drops broken rows', () => {
    const t = toTrades(
      [
        { id: 'b', timestamp: 2000, price: 2, amount: 1, side: 'sell' },
        { timestamp: 1000, price: 1, amount: 1, side: 'buy' },
        { id: 'c', timestamp: null, price: 1, amount: 1 },
        { id: 'd', timestamp: 3000, price: 1, amount: -1 },
      ],
      req,
    );
    expect(t.trades.map((x) => x.id)).toEqual(['1000:1:1:buy', 'b']);
    expect(t.trades[1]).toMatchObject({ ts_us: 2_000_000, side: 'sell' });
  });
});

describe('candles', () => {
  it('rows become objects, sorted, broken rows dropped, missing volume is 0', () => {
    const c = toCandles([[120_000, 2, 3, 1, 2.5, 4], [60_000, 1, 2, 0.5, 1.5, null], [180_000, null, 1, 1, 1, 1]], req, '1m');
    expect(c.candles).toEqual([
      { ts_us: 60_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 },
      { ts_us: 120_000_000, open: 2, high: 3, low: 1, close: 2.5, volume: 4 },
    ]);
  });
});

describe('markets and steps', () => {
  it.each([
    [{ spot: true }, 'spot', true],
    [{ type: 'spot', margin: true }, 'margin', true],
    [{ spot: true }, 'margin', false],
    [{ swap: true }, 'futures', true],
    [{ type: 'future' }, 'futures', true],
    [{ spot: true }, 'futures', false],
  ] as const)('%j in %s: %s', (raw, market, expected) => {
    expect(inMarket(raw as Record<string, unknown>, market)).toBe(expected);
  });

  it.each([
    [0.01, 'tick', 0.01],
    [5, 'tick', 5],
    [2, 'decimals', 0.01],
    [8, 'decimals', 0.00000001],
    [1.5, 'decimals', null],
    [4, 'significant', null],
    [0.5, undefined, 0.5],
    [8, undefined, null],
    [0, 'tick', null],
  ] as const)('step of %s in %s mode is %s', (value, mode, expected) => {
    expect(stepOf(value, mode)).toBe(expected);
  });

  it('market info carries steps and limits', () => {
    const info = toMarketInfo(
      { symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT', active: true, contract: false, precision: { price: 2, amount: 5 }, limits: { amount: { min: 0.00001 }, cost: { min: 5 } } },
      req,
      'decimals',
    );
    expect(info).toMatchObject({ price_step: 0.01, amount_step: 0.00001, min_amount: 0.00001, min_cost: 5, max_amount: null, contract: false });
  });
});

describe('account', () => {
  it('balances: zero currencies dropped, total derived from free + used', () => {
    const b = toBalances({ timestamp: 1000, free: { BTC: 1, ETH: 0, USDT: 5 }, used: { BTC: 0.5, ETH: 0, USDT: 0 }, total: { BTC: 1.5, ETH: 0 } }, 'acc', 'binance', null, NOW);
    expect(b.balances).toEqual([
      { currency: 'BTC', free: 1, used: 0.5, total: 1.5 },
      { currency: 'USDT', free: 5, used: 0, total: 5 },
    ]);
    expect(b.ts_us).toBe(1_000_000);
  });

  it('orders: cancelled becomes canceled, a market order has no price, fee kept', () => {
    const o = toOrder(
      { id: 1, symbol: 'BTC/USDT', type: 'market', side: 'sell', status: 'cancelled', amount: 1, filled: 0.4, timestamp: 1000, fee: { currency: 'USDT', cost: 0.1 } },
      req,
      NOW,
    );
    expect(o).toMatchObject({ id: '1', status: 'canceled', price: null, amount: 1, filled: 0.4, fee: { currency: 'USDT', cost: 0.1, rate: null } });
    expect(toOrder({ symbol: 'BTC/USDT' }, req, NOW)).toBeNull();
  });

  it('positions: empty ones dropped, side from the sign when missing', () => {
    expect(toPosition({ symbol: 'BTC/USDT:USDT', contracts: 0 }, { exchange: 'binance', market: 'futures' }, NOW)).toBeNull();
    expect(toPosition({ symbol: 'BTC/USDT:USDT', contracts: -2, marginMode: 'cross' }, { exchange: 'binance', market: 'futures' }, NOW)).toMatchObject({
      side: 'short',
      contracts: 2,
      margin_mode: 'cross',
    });
  });

  it('own trades keep the order id and maker or taker', () => {
    const t = toMyTrade({ id: 't', order: 'o', symbol: 'BTC/USDT', timestamp: 5, price: 1, amount: 2, side: 'buy', takerOrMaker: 'maker', cost: 2 }, req);
    expect(t).toMatchObject({ id: 't', order_id: 'o', taker_or_maker: 'maker', cost: 2, ts_us: 5000 });
  });
});

describe('ledger entries', () => {
  const now = 1_700_000_000_000_000 as never;
  it('keeps the amount unsigned with the direction ccxt gives', () => {
    expect(
      toLedgerEntry({ id: 7, timestamp: 1_700_000_000_000, direction: 'out', account: 'spot', referenceId: 'o1', type: 'TRADE', currency: 'USDT', amount: 12.5, after: 87.5, status: 'ok', fee: { cost: 0.1, currency: 'USDT' } }, now),
    ).toEqual({
      id: '7', type: 'trade', direction: 'out', currency: 'USDT', amount: 12.5, balance_after: 87.5, fee: { currency: 'USDT', cost: 0.1, rate: null },
      status: 'ok', reference_id: 'o1', wallet: 'spot', ts_us: 1_700_000_000_000_000, ts_precision: 'ms',
    });
  });

  it('takes the direction from a signed amount, and makes an id when there is none', () => {
    const e = toLedgerEntry({ timestamp: 1_700_000_000_000, currency: 'BTC', amount: -0.5, type: 'withdrawal' }, now)!;
    expect(e).toMatchObject({ direction: 'out', amount: 0.5, status: null, wallet: null, reference_id: null });
    expect(e.id).toBe('1700000000000000-BTC--0.5');
    expect(toLedgerEntry({ amount: 1 }, now)).toBeNull();
  });
});
