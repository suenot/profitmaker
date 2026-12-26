import { describe, expect, it } from 'vitest';
import { asUs } from '../lib/time';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { createPrefs, loadPrefs } from '../state/prefs';
import { MAX_KEPT_LEVERAGES, leverageKey, leverageTerms, loadLeverages, readLeverage, withLeverage } from './leverage';

describe('the leverage of an order', () => {
  it('is asked where the exchange takes one with each order', () => {
    expect(leverageTerms({ order_leverage: true, expiry_ts_us: null })).toBe('swap');
    expect(leverageTerms({ order_leverage: true, expiry_ts_us: asUs(1_800_000_000_000_000) })).toBe('future');
    expect(leverageTerms({ order_leverage: false, expiry_ts_us: null })).toBe(null);
    // A server before contract 1.29.0 says nothing of it.
    expect(leverageTerms({ expiry_ts_us: null })).toBe(null);
  });

  it('is a whole number from 1 to 1000', () => {
    expect([' 10 ', '010', '1', '1000'].map(readLeverage)).toEqual([10, 10, 1, 1000]);
    expect(['', '0', '1001', '2.5', '-3', '1e2', '5x'].map(readLeverage)).toEqual(Array(7).fill(null));
  });

  it('is kept per account and instrument', () => {
    const t = { account_id: 'a1', exchange: 'kucoin', market: 'futures' as const, symbol: 'BTC/USDT:USDT' };
    expect(leverageKey(t)).not.toBe(leverageKey({ ...t, account_id: 'a2' }));
    expect(leverageKey(t)).not.toBe(leverageKey({ ...t, symbol: 'ETH/USDT:USDT' }));
    expect(withLeverage({ a: 2, b: 3 }, 'a', 5)).toEqual({ a: 5, b: 3 });
    expect(withLeverage({ a: 2, b: 3 }, 'a', null)).toEqual({ b: 3 });
  });

  it('forgets the one set longest ago once too many are kept', () => {
    let kept: Record<string, number> = {};
    for (let i = 0; i < MAX_KEPT_LEVERAGES; i++) kept = withLeverage(kept, `k${i}`, 2);
    kept = withLeverage(withLeverage(kept, 'k0', 3), 'new', 4);
    expect(Object.keys(kept)).toHaveLength(MAX_KEPT_LEVERAGES);
    expect(kept).toMatchObject({ k0: 3, new: 4 });
    expect(kept).not.toHaveProperty('k1');
  });

  it('comes back from the stored preferences without what is not a leverage', () => {
    expect(loadLeverages({ a: 5, b: 0, c: '7', d: 2.5, e: 5000, f: null })).toEqual({ a: 5 });
    expect([null, [3], 'x', 4].map(loadLeverages)).toEqual([{}, {}, {}, {}]);
    expect(loadPrefs({ order_leverage: { a: 5, b: 'x' } }, 1)).toMatchObject({ order_leverage: { a: 5 } });
    expect(loadPrefs({}, 1)).toMatchObject({ order_leverage: {} });
    const prefs = createPrefs(createDocHost({ backend: memoryBackend() }));
    expect(prefs.state.order_leverage).toEqual({});
  });
});
