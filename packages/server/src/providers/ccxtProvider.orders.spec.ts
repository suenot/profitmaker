import { describe, expect, it, vi } from 'vitest';

/** Order history on exchanges that have no single list of all orders. */

const ccxtInstance = { current: null as any };
vi.mock('../services/ccxtCache', () => ({ getCCXTInstance: async () => ccxtInstance.current }));

const { ccxtProviderFactory } = await import('./ccxtProvider');

async function trading(exchange: object) {
  ccxtInstance.current = exchange;
  return (await ccxtProviderFactory.create({ exchange: 'test' } as any)).trading!;
}

const order = (id: string, timestamp: number, status: string) => ({ id, timestamp, status });

describe('fetchOrders', () => {
  it('takes the one list where the exchange has it', async () => {
    const fetchOrders = vi.fn(async () => [order('1', 1, 'open')]);
    const fetchOpenOrders = vi.fn();
    const t = await trading({ has: { fetchOrders: true, fetchOpenOrders: true }, fetchOrders, fetchOpenOrders });
    expect(await t.fetchOrders('BTC/USDT', 5, 10)).toEqual([order('1', 1, 'open')]);
    expect(fetchOrders).toHaveBeenCalledWith('BTC/USDT', 5, 10);
    expect(fetchOpenOrders).not.toHaveBeenCalled();
  });

  it('puts the open and the past orders together where it does not, oldest first, each once', async () => {
    const t = await trading({
      has: { fetchOpenOrders: true, fetchClosedOrders: true, fetchCanceledOrders: true },
      fetchOpenOrders: async () => [order('4', 40, 'open'), order('2', 20, 'open')],
      // Filled between the two reads: the later state counts.
      fetchClosedOrders: async () => [order('1', 10, 'closed'), order('2', 20, 'closed')],
      fetchCanceledOrders: async () => [order('3', 30, 'canceled')],
    });
    const all = [order('1', 10, 'closed'), order('2', 20, 'closed'), order('3', 30, 'canceled'), order('4', 40, 'open')];
    expect(await t.fetchOrders('BTC/USDT')).toEqual(all);
    expect(await t.fetchOrders('BTC/USDT', undefined, 2)).toEqual(all.slice(-2));
  });

  it('reads the past orders once where one call has both kinds', async () => {
    const fetchClosedOrders = vi.fn();
    const t = await trading({
      has: { fetchOpenOrders: true, fetchCanceledAndClosedOrders: true, fetchClosedOrders: true },
      fetchOpenOrders: async () => [],
      fetchCanceledAndClosedOrders: async () => [order('1', 10, 'canceled')],
      fetchClosedOrders,
    });
    expect(await t.fetchOrders('BTC/USDT')).toEqual([order('1', 10, 'canceled')]);
    expect(fetchClosedOrders).not.toHaveBeenCalled();
  });

  it('is empty where the exchange has none of the lists', async () => {
    expect(await (await trading({ has: {} })).fetchOrders('BTC/USDT')).toEqual([]);
  });
});
