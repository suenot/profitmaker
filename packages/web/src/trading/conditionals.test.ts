import { describe, expect, it, vi } from 'vitest';
import type { ConditionalOrder } from '@profitmaker/types/contract';
import { cancelConditionals, conditionalLabel, conditionalLevel, conditionalsOf, createTrailingPeaks } from './conditionals';

const cond = (o: Partial<ConditionalOrder> = {}): ConditionalOrder => ({
  id: 'c1', account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 0.5, kind: 'stop_loss', when: 'below',
  trigger_price: 96.4, trail_percent: null, trail_amount: null, peak_price: null, order_type: 'market', limit_price: null, reduce_only: false,
  oco_group: null, status: 'active', order_id: null, message: null, created_ts_us: 0, updated_ts_us: 0, fired_ts_us: null, ...o,
});

describe('conditional orders as the widgets show them', () => {
  it('fires a fixed order at its trigger price', () => {
    expect(conditionalLevel(cond())).toBe(96.4);
    expect(conditionalLevel(cond(), 120)).toBe(96.4);
  });

  it('trails a sell below the best price, moved on by the last price as the server does', () => {
    const ts = cond({ kind: 'trailing_stop', trigger_price: null, trail_percent: 2, peak_price: 100 });
    expect(conditionalLevel(ts)).toBeCloseTo(98);
    expect(conditionalLevel(ts, 110)).toBeCloseTo(107.8);
    // A lower last price does not pull the best price down.
    expect(conditionalLevel(ts, 90)).toBeCloseTo(98);
    // A buy trails above the lowest price, by an amount.
    const buy = cond({ kind: 'trailing_stop', side: 'buy', trigger_price: null, trail_amount: 5, peak_price: 100 });
    expect(conditionalLevel(buy, 95)).toBe(100);
    expect(conditionalLevel(buy, 105)).toBe(105);
    // No best price and no last price yet: no level.
    expect(conditionalLevel(cond({ kind: 'trailing_stop', trigger_price: null, trail_percent: 2 }))).toBeNull();
  });

  it('keeps the best price a widget saw, so a retracement does not pull a trailing level back', () => {
    const peaks = createTrailingPeaks();
    const ts = cond({ kind: 'trailing_stop', trigger_price: null, trail_percent: 2, peak_price: 100 });
    expect(peaks([ts], 110)[0]!.peak_price).toBe(110);
    const back = peaks([ts], 108)[0]!;
    expect(back.peak_price).toBe(110);
    expect(conditionalLevel(back, 108)).toBeCloseTo(107.8);
    // A fixed order passes through; a gone order is forgotten.
    expect(peaks([cond()], 120)[0]).toEqual(cond());
    expect(peaks([ts], 90)[0]!.peak_price).toBe(100);
  });

  it('labels an order', () => {
    expect(conditionalLabel(cond(), String, String)).toBe('Stop loss: sell 0.5 at ≤ 96.4');
    expect(conditionalLabel(cond({ kind: 'trailing_stop', trigger_price: null, trail_percent: 2, peak_price: 104 }), String, String)).toBe('Trailing stop: sell 0.5, 2% behind 104');
  });

  it('keeps the active orders of one account and instrument', () => {
    const list = [cond(), cond({ id: 'c2', account_id: 'a2' }), cond({ id: 'c3', market: 'futures' }), cond({ id: 'c4', status: 'canceled' })];
    expect(conditionalsOf(list, { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }).map((o) => o.id)).toEqual(['c1']);
    expect(conditionalsOf(list, null)).toEqual([]);
  });

  it('cancels each order and reports the ones the server refused', async () => {
    const query = vi.fn(async (_: string, i: { id: string }) => {
      if (i.id === 'c2') throw new Error('not found');
      return cond({ id: i.id, status: 'canceled' });
    });
    const applyConditional = vi.fn();
    expect(await cancelConditionals({ query, applyConditional } as never, ['c1', 'c2'])).toEqual({ canceled: 1, failed: ['not found'] });
    expect(query).toHaveBeenCalledWith('conditional.cancel', { id: 'c1' });
    // The answer goes into the list at once: over HTTP no change event follows.
    expect(applyConditional).toHaveBeenCalledWith(cond({ id: 'c1', status: 'canceled' }));
  });
});
