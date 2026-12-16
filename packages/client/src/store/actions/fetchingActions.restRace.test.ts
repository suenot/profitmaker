import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { createFetchingActions } from './fetchingActions';
import { createSubscriptionActions } from './subscriptionActions';
import type { DataProviderStore } from '../types';

// Every REST fetch waits until the test settles it, so a test can hold the
// first fetch in flight while widgets unsubscribe and subscribe again.
const pending: Array<(trades: unknown[]) => void> = [];
const proxy = { fetchTrades: vi.fn() };

vi.mock('../providers/ccxtServerProvider', () => ({
  createCCXTServerProvider: () => ({
    getMetadataInstance: async () => proxy,
    getWebSocketInstance: async () => proxy,
    disconnectWebSocket: async () => {},
  }),
}));

const provider = { id: 'p1', type: 'ccxt-server', config: { serverUrl: 'http://localhost:3001' } };
const stores: Array<{ getState: () => DataProviderStore }> = [];

function makeStore() {
  const store = create<DataProviderStore>()(immer((set, get, api) => ({
    providers: { p1: provider },
    activeSubscriptions: {},
    dataFetchSettings: { method: 'rest', restIntervals: { trades: 1000, candles: 5000, orderbook: 500, balance: 30000, ticker: 600000 } },
    getProviderForExchange: () => provider,
    getSubscriptionKey: (exchange: string, symbol: string, dataType: string, _tf?: string, market = 'spot', providerId?: string) =>
      [providerId, exchange, market, symbol, dataType].filter(Boolean).join(':'),
    updateTrades: vi.fn(),
    updateCandles: vi.fn(),
    updateOrderBook: vi.fn(),
    ...createFetchingActions(set, get, api),
    ...createSubscriptionActions(set, get, api),
  }) as unknown as DataProviderStore));
  stores.push(store);
  return store;
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('REST polling survives an unsubscribe during the first fetch (#113)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    pending.length = 0;
    proxy.fetchTrades.mockReset();
    proxy.fetchTrades.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const store of stores.splice(0)) {
      for (const key of Object.keys(store.getState().activeSubscriptions)) store.getState().forceCloseSubscription(key);
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['the stale fetch lands first', [0, 1]],
    ['the new fetch lands first', [1, 0]],
  ])('keeps one interval and stops it on the last unsubscribe: %s', async (_label, order) => {
    const s = makeStore().getState();

    void s.subscribe('w1', 'binance', 'BTC/USDT', 'trades');
    await vi.waitFor(() => expect(pending).toHaveLength(1));

    // The widget unmounts while its first fetch is in flight, another one mounts.
    s.unsubscribe('w1', 'binance', 'BTC/USDT', 'trades');
    void s.subscribe('w2', 'binance', 'BTC/USDT', 'trades');
    await vi.waitFor(() => expect(pending).toHaveLength(2));

    for (const i of order) {
      pending[i]([]);
      await settle();
    }
    expect(vi.getTimerCount()).toBe(1);

    s.unsubscribe('w2', 'binance', 'BTC/USDT', 'trades');
    expect(vi.getTimerCount()).toBe(0);

    // Nothing polls after the last widget left.
    const calls = proxy.fetchTrades.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(proxy.fetchTrades).toHaveBeenCalledTimes(calls);
  });
});
