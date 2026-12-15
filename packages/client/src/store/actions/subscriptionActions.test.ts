import { describe, it, expect, vi } from 'vitest';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { createSubscriptionActions } from './subscriptionActions';
import type { DataProviderStore } from '../types';
import { widgetSubscriberId } from '../utils/subscribers';

// Minimal store: only the fields subscribe/unsubscribe read.
function makeStore() {
  const startDataFetching = vi.fn(async () => {});
  const stopDataFetching = vi.fn();
  const store = create<DataProviderStore>()(immer((set, get, api) => ({
    activeSubscriptions: {},
    dataFetchSettings: { method: 'rest' },
    getProviderForExchange: () => ({ id: 'p1' }),
    getSubscriptionKey: (exchange: string, symbol: string, dataType: string, timeframe?: string, market = 'spot', providerId?: string) =>
      [providerId, exchange, market, symbol, dataType, timeframe].filter(Boolean).join(':'),
    startDataFetching,
    stopDataFetching,
    ...createSubscriptionActions(set, get, api),
  }) as unknown as DataProviderStore));
  return { store, startDataFetching, stopDataFetching };
}

describe('subscriptionActions subscriber identity (#71)', () => {
  it('a repeat subscribe by one widget does not keep the stream alive after it leaves', async () => {
    const { store, startDataFetching, stopDataFetching } = makeStore();
    const s = store.getState();
    await s.subscribe('w1', 'binance', 'BTC/USDT', 'trades');
    await s.subscribe('w1', 'binance', 'BTC/USDT', 'trades');
    expect(startDataFetching).toHaveBeenCalledTimes(1);
    const [entry] = Object.values(store.getState().activeSubscriptions);
    expect(entry.subscriberCount).toBe(1);

    s.unsubscribe('w1', 'binance', 'BTC/USDT', 'trades');
    expect(stopDataFetching).toHaveBeenCalledTimes(1);
    expect(store.getState().activeSubscriptions).toEqual({});
  });

  it('an unsubscribe by an id that never subscribed does not drop another widget', async () => {
    const { store, stopDataFetching } = makeStore();
    const s = store.getState();
    await s.subscribe('w1', 'binance', 'BTC/USDT', 'orderbook');
    s.unsubscribe('w2', 'binance', 'BTC/USDT', 'orderbook');
    s.unsubscribe('w2', 'binance', 'BTC/USDT', 'orderbook');
    expect(stopDataFetching).not.toHaveBeenCalled();
    const [entry] = Object.values(store.getState().activeSubscriptions);
    expect(entry.subscribers).toEqual(['w1']);
  });

  it('keeps the stream until the last of two widgets leaves', async () => {
    const { store, stopDataFetching } = makeStore();
    const s = store.getState();
    await s.subscribe('w1', 'binance', 'ETH/USDT', 'candles', '1m');
    await s.subscribe('w2', 'binance', 'ETH/USDT', 'candles', '1m');
    s.unsubscribe('w1', 'binance', 'ETH/USDT', 'candles', '1m');
    expect(stopDataFetching).not.toHaveBeenCalled();
    s.unsubscribe('w1', 'binance', 'ETH/USDT', 'candles', '1m');
    expect(stopDataFetching).not.toHaveBeenCalled();
    s.unsubscribe('w2', 'binance', 'ETH/USDT', 'candles', '1m');
    expect(stopDataFetching).toHaveBeenCalledTimes(1);
  });
});

describe('settings panel shares the widget subscription (#72)', () => {
  it('a subscribe from the settings drawer is stopped by the widget cleanup', async () => {
    const { store, stopDataFetching } = makeStore();
    const s = store.getState();
    const id = widgetSubscriberId('w1');
    await s.subscribe(id, 'binance', 'BTC/USDT', 'trades'); // widget mount
    await s.subscribe(id, 'binance', 'BTC/USDT', 'trades'); // Subscribe button in the drawer
    s.unsubscribe(id, 'binance', 'BTC/USDT', 'trades');     // widget unmount
    expect(stopDataFetching).toHaveBeenCalledTimes(1);
    expect(store.getState().activeSubscriptions).toEqual({});
  });
});

describe('subscribe — balance (#84)', () => {
  it('refuses a balance subscription instead of starting a dead stream', async () => {
    const { store, startDataFetching } = makeStore();
    const result = await store.getState().subscribe('w1', 'binance', 'BTC/USDT', 'balance');
    expect(result.success).toBe(false);
    expect(result.error).toContain('fetchBalance(accountId');
    expect(store.getState().activeSubscriptions).toEqual({});
    expect(startDataFetching).not.toHaveBeenCalled();
  });
});
