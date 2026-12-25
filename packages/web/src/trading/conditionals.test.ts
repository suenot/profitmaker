import { describe, expect, it, vi } from 'vitest';
import type { ConditionalOrder } from '@profitmaker/types/contract';
import { cancelConditionals, conditionalLabel, conditionalLevel, conditionalsOf, priceText, allowedDays, daysWithoutSignIn, firesUntil, signInNeed, withoutSignIn, withoutSignInNote, SIGN_IN_NOTE } from './conditionals';

const cond = (o: Partial<ConditionalOrder> = {}): ConditionalOrder => ({
  id: 'c1', account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 0.5, kind: 'stop_loss', when: 'below',
  trigger_price: 96.4, trail_percent: null, trail_amount: null, peak_price: null, order_type: 'market', limit_price: null, reduce_only: false,
  oco_group: null, status: 'active', order_id: null, message: null, created_ts_us: 0, updated_ts_us: 0, fired_ts_us: null, ...o,
});

describe('conditional orders as the widgets show them', () => {
  it('fires a fixed order at its trigger price', () => {
    expect(conditionalLevel(cond())).toBe(96.4);
  });

  it('trails a sell below the server\'s best price and a buy above it', () => {
    expect(conditionalLevel(cond({ kind: 'trailing_stop', trigger_price: null, trail_percent: 2, peak_price: 100 }))).toBeCloseTo(98);
    expect(conditionalLevel(cond({ kind: 'trailing_stop', side: 'buy', trigger_price: null, trail_amount: 5, peak_price: 100 }))).toBe(105);
    // Before the server has seen a price: no level.
    expect(conditionalLevel(cond({ kind: 'trailing_stop', trigger_price: null, trail_percent: 2 }))).toBeNull();
  });

  it('writes a price with the digits the server holds', () => {
    expect(priceText(100000.00001)).toBe('100000.00001');
    expect(priceText(88738.66, true)).toBe('88,738.66');
    expect(priceText(0.1 + 0.2)).toBe('0.3');
    expect(priceText(1e-9)).toBe('1e-9');
  });

  it('labels an order', () => {
    expect(conditionalLabel(cond(), String, String)).toBe('Stop loss: sell 0.5 at ≤ 96.4');
    expect(conditionalLabel(cond({ kind: 'trailing_stop', trigger_price: null, trail_percent: 2, peak_price: 104 }), String, String)).toBe('Trailing stop: sell 0.5, 2% behind 104');
  });

  it('names the leverage an entry goes out with', () => {
    expect(conditionalLabel(cond({ kind: 'trigger', side: 'buy', when: 'above', leverage: 5 }), String, String)).toBe('Stop: buy 0.5 at ≥ 96.4, 5x');
    expect(conditionalLabel(cond({ leverage: null }), String, String)).toBe('Stop loss: sell 0.5 at ≤ 96.4');
  });

  it('names the steps of a distance by time after the level in force', () => {
    const steps = [{ after_us: 0, percent: 10 }, { after_us: 30_000_000, percent: 2 }];
    expect(conditionalLabel(cond({ steps }), String, String)).toBe('Stop loss: sell 0.5 at ≤ 96.4 (10%, 2% after 30s)');
    expect(conditionalLabel(cond({ kind: 'trailing_stop', trigger_price: null, trail_percent: 10, peak_price: 104, steps }), String, String)).toBe('Trailing stop: sell 0.5, 10% behind 104 (10%, 2% after 30s)');
  });

  it('names the end of the sign-in an order waits on, in the zone of the terminal', () => {
    const until = Date.UTC(2026, 11, 23, 10, 5) * 1000;
    expect(firesUntil({ sign_in_until_ts_us: until }, 'utc')).toBe(' until your sign-in ends on Dec 23, 2026 at 10:05');
    expect(firesUntil({ sign_in_until_ts_us: null }, 'utc')).toBe('');
    expect(firesUntil({}, 'utc')).toBe('');
    expect(firesUntil({ sign_in_until_ts_us: 0 }, 'utc')).toBe('');
  });

  it('names the end of the order\'s own permission, and both ends when the sign-in lasts longer', () => {
    const own = Date.UTC(2027, 0, 22, 10, 5) * 1000;
    const before = Date.UTC(2026, 11, 24, 10, 5) * 1000;
    const signIn = Date.UTC(2026, 11, 30, 10, 5) * 1000;
    expect(firesUntil({ sign_in_until_ts_us: own, without_sign_in_until_ts_us: own }, 'utc')).toBe(' until Jan 22, 2027 at 10:05, also after you sign out');
    expect(firesUntil({ sign_in_until_ts_us: signIn, without_sign_in_until_ts_us: before }, 'utc')).toBe(' until your sign-in ends on Dec 30, 2026 at 10:05, or Dec 24, 2026 at 10:05 if you sign out');
    expect(signInNeed({ sign_in_until_ts_us: own, without_sign_in_until_ts_us: own }, 'utc')).toBe('It fires until Jan 22, 2027 at 10:05 even if you are signed out.');
    expect(signInNeed({ sign_in_until_ts_us: 0, without_sign_in_until_ts_us: null }, 'utc')).toBe(SIGN_IN_NOTE);
    expect(signInNeed({ sign_in_until_ts_us: null }, 'utc')).toBe('');
  });

  it('offers the terms the server allows, and keeps a chosen one within them', () => {
    const days = (n: number) => n * 86_400_000_000;
    expect(daysWithoutSignIn(days(90))).toEqual([0, 1, 7, 30, 90]);
    expect(daysWithoutSignIn(days(14))).toEqual([0, 1, 7, 14]);
    expect(daysWithoutSignIn(days(365))).toEqual([0, 1, 7, 30, 90, 365]);
    expect(daysWithoutSignIn(days(1))).toEqual([0, 1]);
    expect(daysWithoutSignIn(0)).toEqual([0]);
    expect(daysWithoutSignIn(undefined)).toEqual([0]);
    expect(allowedDays([0, 1, 7, 14], 30)).toBe(14);
    expect(allowedDays([0, 1, 7, 30, 90], 14)).toBe(7);
    expect(allowedDays([0], 90)).toBe(0);
    expect(withoutSignIn(7)).toEqual({ without_sign_in_us: days(7) });
    expect(withoutSignIn(0)).toEqual({});
    expect(withoutSignInNote(1)).toMatch(/^For 1 day it fires/);
    expect(withoutSignInNote(30)).toMatch(/^For 30 days it fires/);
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
