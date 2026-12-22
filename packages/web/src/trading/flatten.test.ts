import { describe, expect, it, vi } from 'vitest';
import type { Position } from '@profitmaker/types/contract';
import { ApiError } from '../server/http';
import { orUnknownOutcome } from '../server/unknownOutcome';
import { cancelAndFlatten, openPosition } from './flatten';
import type { TradeTarget } from './orders';

const futures: TradeTarget = { account_id: 'a1', exchange: 'binance', market: 'futures', symbol: 'BTC/USDT:USDT' };
const pos = (side: 'long' | 'short', contracts: number) => ({ symbol: futures.symbol, side, contracts }) as Position;
const order = { id: 'o1', symbol: futures.symbol, status: 'open' };

/** A bus whose account reads walk through the given snapshots, the last one repeating. */
function fakeTrader(snaps: { orders: unknown[]; positions: Position[] }[], opts: { refuseClose?: boolean; loseClose?: boolean; refuseCancel?: boolean } = {}) {
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  let i = 0;
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    calls.push({ name, input });
    const snap = snaps[Math.min(i, snaps.length - 1)]!;
    if (name === 'orders.cancelAll') return opts.refuseCancel ? { account_id: 'a1', canceled: [], failed: [{ order_id: 'o1', message: 'order is locked' }] } : { account_id: 'a1', canceled: ['o1'], failed: [] };
    if (name === 'account.orders') return { account_id: 'a1', orders: snap.orders };
    if (name === 'account.positions') {
      i++;
      return { account_id: 'a1', positions: snap.positions };
    }
    if (name === 'orders.place') {
      if (opts.refuseClose) throw new Error('insufficient margin');
      if (opts.loseClose) throw orUnknownOutcome('orders.place', new ApiError('TIMEOUT', 'no answer', 0, true));
      return { id: 'c1' };
    }
    throw new Error(name);
  });
  const refreshAccount = vi.fn();
  return { t: { bus: { query } as never, data: { refreshAccount } }, calls };
}

const fast = { sleep: async () => {}, attempts: 8 };

describe('cancel all and flatten', () => {
  it('closes the position read after the orders cleared, with a reduce-only market order', async () => {
    const { t, calls } = fakeTrader([
      { orders: [order], positions: [pos('long', 2)] },
      { orders: [], positions: [pos('long', 3)] },
      { orders: [], positions: [pos('long', 3)] },
      { orders: [], positions: [pos('long', 3)] },
      { orders: [], positions: [] },
    ]);
    await expect(cancelAndFlatten(t, futures, fast)).resolves.toEqual({ ok: true, canceled: 1, flattened: 3 });
    const place = calls.find((c) => c.name === 'orders.place')!;
    expect(place.input).toMatchObject({ side: 'sell', type: 'market', amount: 3, reduce_only: true, market: 'futures' });
    expect(calls[0]!.name).toBe('orders.cancelAll');
  });

  it('sends no close order while orders stay open', async () => {
    const { t, calls } = fakeTrader([{ orders: [order], positions: [pos('short', 1)] }]);
    const r = await cancelAndFlatten(t, futures, fast);
    expect(r).toMatchObject({ ok: false, flattened: 0 });
    expect(r.message).toMatch(/no close order was sent/);
    expect(calls.some((c) => c.name === 'orders.place')).toBe(false);
  });

  it('reports a flat account and a refused close', async () => {
    expect(await cancelAndFlatten(fakeTrader([{ orders: [], positions: [] }]).t, futures, fast)).toEqual({ ok: true, canceled: 1, flattened: 0 });
    const r = await cancelAndFlatten(fakeTrader([{ orders: [], positions: [pos('short', 1)] }], { refuseClose: true }).t, futures, fast);
    expect(r).toMatchObject({ ok: false, flattened: 0 });
    expect(r.message).toMatch(/refused: insufficient margin/);
    const lost = await cancelAndFlatten(fakeTrader([{ orders: [], positions: [pos('short', 1)] }], { loseClose: true }).t, futures, fast);
    expect(lost.message).toMatch(/not confirmed: .*check the open orders and positions/);
  });

  it('on spot only cancels', async () => {
    const { t, calls } = fakeTrader([{ orders: [], positions: [] }]);
    expect(await cancelAndFlatten(t, { ...futures, market: 'spot', symbol: 'BTC/USDT' }, fast)).toEqual({ ok: true, canceled: 1, flattened: 0 });
    expect(calls.map((c) => c.name)).toEqual(['orders.cancelAll']);
    const refused = await cancelAndFlatten(fakeTrader([{ orders: [], positions: [] }], { refuseCancel: true }).t, { ...futures, market: 'spot', symbol: 'BTC/USDT' }, fast);
    expect(refused).toEqual({ ok: false, canceled: 0, flattened: 0, message: '1 orders not canceled: order is locked' });
  });

  it('refuses hedge mode', () => {
    expect(() => openPosition([pos('long', 1), pos('short', 1)], futures.symbol)).toThrow(/hedge mode/);
    expect(openPosition([pos('long', 0)], futures.symbol)).toBeNull();
  });
});
