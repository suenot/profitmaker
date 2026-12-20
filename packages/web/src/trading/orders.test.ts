import { describe, expect, it, vi } from 'vitest';
import type { Group } from '@profitmaker/types/contract';
import { cancelAllOrders, cancelOrder, placeOrder, tradeTarget } from './orders';

const order = { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.01, price: 100 } as const;

describe('orders from the page', () => {
  it('sends the trade commands and reads the account again, after a failure too', async () => {
    const query = vi.fn(async (name: string) => {
      if (name === 'orders.cancel') throw new Error('network');
      return { name };
    });
    const refreshAccount = vi.fn();
    const t = { bus: { query } as never, data: { refreshAccount } };
    await expect(placeOrder(t, order)).resolves.toEqual({ name: 'orders.place' });
    await expect(cancelOrder(t, { account_id: 'a1', exchange: 'binance', symbol: 'BTC/USDT', order_id: 'o1' })).rejects.toThrow('network');
    await cancelAllOrders(t, { account_id: 'a1', exchange: 'binance', symbol: 'BTC/USDT' });
    expect(query.mock.calls.map((c) => c[0])).toEqual(['orders.place', 'orders.cancel', 'orders.cancelAll']);
    expect(refreshAccount.mock.calls).toEqual([['a1'], ['a1'], ['a1']]);
  });

  it('trades only for a group with an account and a whole instrument', () => {
    const g = { account: 'a1', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' } as Group;
    expect(tradeTarget(g)).toEqual({ target: { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } });
    expect(tradeTarget({ ...g, account: null })).toEqual({ block: 'account' });
    expect(tradeTarget({ ...g, trading_pair: null })).toEqual({ block: 'instrument' });
    expect(tradeTarget(undefined)).toEqual({ block: 'account' });
  });
});
