import { describe, expect, it } from 'vitest';
import { dealFromV1, fillKey, loadDeals, type Deal, type DealFill } from '../../state/deals';
import { dealStats, formatSpan, importRoundTrips, mainQuote, summary } from './model';

const T = Date.parse('2026-12-01T00:00:00Z') * 1000;
const H = 3_600_000_000;
let n = 0;
const fill = (o: Partial<DealFill> & Pick<DealFill, 'side' | 'amount' | 'price'>): DealFill => {
  const base = { account_id: 'a1', exchange: 'binance', market: 'spot' as const, symbol: 'BTC/USDT', id: `f${++n}`, order_id: null, fee: null, ts_us: T + n * H, ...o };
  return { key: fillKey(base), ...base };
};
const deal = (fills: DealFill[], id = 'd'): Deal => ({ id, name: id, note: '', created_ts_us: T, fills });

describe('deal figures', () => {
  it('values a round trip after fees in the quote, and keeps other fees apart', () => {
    const s = dealStats(deal([
      fill({ side: 'buy', amount: 0.1, price: 90000, fee: { currency: 'USDT', cost: 9 } }),
      fill({ side: 'sell', amount: 0.1, price: 92000, fee: { currency: 'BNB', cost: 0.01 } }),
    ]));
    expect(s.byQuote).toEqual([{ quote: 'USDT', debited: 9000, credited: 9200, fees: 9, realized: 200, pnl: 191 }]);
    expect(s.otherFees).toEqual([{ currency: 'BNB', cost: 0.01 }]);
    expect(s.closed).toBe(true);
    expect(s.open).toEqual([]);
    expect(formatSpan(s.openUs!, s.lastUs!)).toBe('1h');
  });

  it('says what an open deal still holds', () => {
    const s = dealStats(deal([fill({ side: 'buy', amount: 2, price: 10, symbol: 'SOL/USDT' }), fill({ side: 'sell', amount: 0.5, price: 12, symbol: 'SOL/USDT' })]));
    expect(s.closed).toBe(false);
    expect(s.open).toEqual([{ symbol: 'SOL/USDT', amount: 1.5 }]);
    // Only the half sold counts: 0.5 × (12 - 10), not 6 - 20.
    expect(s.byQuote[0]!.pnl).toBeCloseTo(1);
  });

  it('values a short closed back and a position that turns the other way', () => {
    const s = dealStats(deal([
      fill({ side: 'sell', amount: 1, price: 3000, symbol: 'ETH/USDT:USDT' }),
      fill({ side: 'buy', amount: 3, price: 2900, symbol: 'ETH/USDT:USDT' }),
      fill({ side: 'sell', amount: 2, price: 2950, symbol: 'ETH/USDT:USDT' }),
    ]));
    // Short 1 closed at +100, then long 2 from 2900 sold at 2950: +100.
    expect(s.byQuote[0]!.realized).toBeCloseTo(200);
    expect(s.closed).toBe(true);
  });
});

describe('import', () => {
  const make = (f: DealFill): Deal => deal([], `deal-${f.id}`);

  it('makes a deal of each round trip, per account and symbol, and leaves a held one open', () => {
    const fills = [
      fill({ side: 'buy', amount: 1, price: 100 }),
      fill({ side: 'sell', amount: 1, price: 110 }),
      fill({ side: 'buy', amount: 2, price: 100, account_id: 'a2' }),
      fill({ side: 'buy', amount: 0.5, price: 105 }),
    ];
    const { created, extended } = importRoundTrips([], fills, make);
    expect(created.map((d) => d.fills.map((f) => f.id))).toEqual([[fills[0]!.id, fills[1]!.id], [fills[2]!.id], [fills[3]!.id]]);
    expect(extended).toEqual([]);
    // Again: nothing new.
    expect(importRoundTrips(created, fills, make)).toEqual({ created: [], extended: [] });
  });

  it('goes on with an open deal until the position is back at zero', () => {
    const buy = fill({ side: 'buy', amount: 1, price: 100 });
    const open = deal([buy], 'open');
    const sell = fill({ side: 'sell', amount: 1, price: 120 });
    const next = fill({ side: 'buy', amount: 1, price: 90 });
    const { created, extended } = importRoundTrips([open], [buy, sell, next], make);
    expect(extended.map((d) => [d.id, d.fills.map((f) => f.id)])).toEqual([['open', [buy.id, sell.id]]]);
    expect(open.fills).toHaveLength(1);
    expect(created.map((d) => d.fills.map((f) => f.id))).toEqual([[next.id]]);
  });

  it('sums closed deals in the main quote', () => {
    const win = deal([fill({ side: 'buy', amount: 1, price: 100 }), fill({ side: 'sell', amount: 1, price: 110 })], 'w');
    const lose = deal([fill({ side: 'buy', amount: 1, price: 100 }), fill({ side: 'sell', amount: 1, price: 95 })], 'l');
    const held = deal([fill({ side: 'buy', amount: 1, price: 100 })], 'h');
    expect(mainQuote([win, lose, held])).toBe('USDT');
    expect(summary([win, lose, held], 'USDT')).toEqual({ closed: 2, wins: 1, winRate: 50, profit: 10, loss: -5 });
  });
});

describe('deals document', () => {
  it('moves a React deal to version 2: fills with µs times, no stored totals', () => {
    const local = '2026-12-05 10:30:00';
    const d = dealFromV1({
      id: 'deal1', name: 'Swing', note: 'n', stocks: 1, coins: 1, pairs: 1, credited: 0, debited: 0, total: 0, credited_trades: 0, debited_trades: 0, total_trades: 1,
      timestamp_open: '', timestamp_closed: '', duration: '',
      trades: [{ uuid: 'u1', order: 'o1', datetime: local, stock: 'BTC', symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 100, amount: 2, fee: 0.2 }],
    });
    expect(d).toEqual({
      id: 'deal1', name: 'Swing', note: 'n', created_ts_us: Date.parse(local.replace(' ', 'T')) * 1000,
      fills: [{ key: JSON.stringify([null, 'spot', 'BTC/USDT', 'u1']), account_id: null, exchange: '', market: 'spot', symbol: 'BTC/USDT', id: 'u1', order_id: 'o1', side: 'buy', price: 100, amount: 2, fee: { currency: 'USDT', cost: 0.2 }, ts_us: Date.parse(local.replace(' ', 'T')) * 1000 }],
    });
    expect(loadDeals({ deals: [{ id: 'x', name: 'X', trades: [] }, { name: 'no id' }] }, 1)?.deals.map((x) => x.id)).toEqual(['x']);
    expect(loadDeals({ deals: [{ id: 'y', name: 'Y', note: '', created_ts_us: 1, fills: [{ key: 'k' }] }] }, 2)?.deals[0]!.fills).toEqual([]);
  });
});
