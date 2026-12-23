import { describe, expect, it } from 'vitest';
import type { Rules } from './model';
import { NO_PROTECTION, protectionPlan, triggerOrder, type ProtectionDraft } from './protection';

const spot = { priceStep: 0.1, amountStep: 0.0001, contract: false } as unknown as Rules;
const perp = { ...spot, contract: true } as Rules;
const draft = (over: Partial<{ tp: Partial<ProtectionDraft['tp']>; sl: Partial<ProtectionDraft['sl']> }>): ProtectionDraft => ({
  tp: { ...NO_PROTECTION.tp, ...over.tp },
  sl: { ...NO_PROTECTION.sl, ...over.sl },
});

describe('protectionPlan', () => {
  it('a long gets a take profit above and a stop below, one OCO group, sells', () => {
    const p = protectionPlan('buy', 0.5, 100, draft({ tp: { on: true, unit: 'percent', value: 5 }, sl: { on: true, unit: 'price', value: 97 } }), spot, 'g1');
    expect(p).toEqual({
      tpPrice: 105,
      slPrice: 97,
      tpLast: null,
      slLast: null,
      orders: [
        { side: 'sell', amount: 0.5, order_type: 'market', reduce_only: false, kind: 'take_profit', when: 'above', trigger_price: 105, oco_group: 'g1' },
        { side: 'sell', amount: 0.5, order_type: 'market', reduce_only: false, kind: 'stop_loss', when: 'below', trigger_price: 97, oco_group: 'g1' },
      ],
    });
  });

  it('a short on a perpetual: buys back, reduce-only, trailing above the low', () => {
    const p = protectionPlan('sell', 1, 200, draft({ sl: { on: true, mode: 'trailing', unit: 'percent', value: 2 } }), perp, 'g2');
    expect(p).toEqual({ tpPrice: null, slPrice: 204, tpLast: null, slLast: null, orders: [{ side: 'buy', amount: 1, order_type: 'market', reduce_only: true, kind: 'trailing_stop', trail_percent: 2 }] });
  });

  const rows = [{ percent: '10', until: '30s' }, { percent: '2', until: '1m' }, { percent: '0.5', until: '' }];
  const steps = [{ after_us: 0, percent: 10 }, { after_us: 30_000_000, percent: 2 }, { after_us: 60_000_000, percent: 0.5 }];

  it('by time: sends the steps with the entry, and shows the first and the last level', () => {
    const p = protectionPlan('buy', 1, 100, draft({ tp: { on: true, steps: rows }, sl: { on: true, steps: rows } }), spot, 'g1');
    const base = { side: 'sell', amount: 1, order_type: 'market', reduce_only: false, oco_group: 'g1' };
    expect(p).toEqual({
      tpPrice: 110, tpLast: 100.5, slPrice: 90, slLast: 99.5,
      orders: [{ ...base, kind: 'take_profit', steps, entry_price: 100 }, { ...base, kind: 'stop_loss', steps, entry_price: 100 }],
    });
  });

  it('by time: a trailing stop follows the best price, so it takes no entry', () => {
    const p = protectionPlan('sell', 1, 200, draft({ sl: { on: true, mode: 'trailing', steps: rows } }), perp, 'g2');
    expect(p).toEqual({ tpPrice: null, tpLast: null, slPrice: 220, slLast: 201, orders: [{ side: 'buy', amount: 1, order_type: 'market', reduce_only: true, kind: 'trailing_stop', steps }] });
  });

  it('by time: says what is wrong with the steps', () => {
    const sl = (over: object) => protectionPlan('buy', 1, 100, draft({ sl: { on: true, ...over } }), spot, 'g');
    expect(sl({ steps: [{ percent: '', until: '' }] })).toEqual({ error: 'Stop loss: enter the percent of each step' });
    expect(sl({ steps: [{ percent: '100', until: '' }] })).toEqual({ error: 'The stop loss must be under 100%' });
    expect(sl({ mode: 'trailing', steps: [{ percent: '60', until: '' }] })).toEqual({ error: 'A trail is at most 50%' });
    expect(protectionPlan('sell', 1, 100, draft({ tp: { on: true, steps: [{ percent: '100', until: '' }] } }), spot, 'g')).toEqual({ error: 'The take profit is too far' });
  });

  it('refuses levels on the wrong side of the entry', () => {
    expect(protectionPlan('buy', 1, 100, draft({ tp: { on: true, unit: 'price', value: 99 } }), spot, 'g')).toEqual({ error: 'The take profit must be above the entry' });
    expect(protectionPlan('sell', 1, 100, draft({ sl: { on: true, unit: 'price', value: 99 } }), spot, 'g')).toEqual({ error: 'The stop loss must be above the entry' });
    expect(protectionPlan('buy', 1, 100, draft({ sl: { on: true, unit: 'percent', value: 100 } }), spot, 'g')).toEqual({ error: 'The stop loss must be under 100%' });
    expect(protectionPlan('buy', 1, 100, draft({ tp: { on: true } }), spot, 'g')).toEqual({ error: 'Enter the take profit' });
  });

  it('a stop entry fires above the price when the level is above it, else below', () => {
    expect(triggerOrder('buy', 1, 105, 100, spot)).toMatchObject({ kind: 'trigger', when: 'above', trigger_price: 105, side: 'buy' });
    expect(triggerOrder('sell', 1, 95, 100, spot)).toMatchObject({ when: 'below' });
    // A sell stop just under the price stays under it after rounding to the tick.
    expect(triggerOrder('sell', 1, 99.95, 100, spot)).toMatchObject({ when: 'below', trigger_price: 99.9 });
    expect(triggerOrder('buy', 1, 100.01, 100, spot)).toMatchObject({ when: 'above', trigger_price: 100.1 });
    expect(triggerOrder('sell', 1, 95, 100, perp, true)).toMatchObject({ reduce_only: true });
    expect(triggerOrder('sell', 1, 95, 100, spot, true)).toMatchObject({ reduce_only: false });
  });
});
