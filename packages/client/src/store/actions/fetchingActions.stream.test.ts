import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { createFetchingActions } from './fetchingActions';
import type { DataProviderStore } from '../types';

// The server proxy a stream provider hands out. Each test sets watchTrades.
const proxy = {
  has: { watchTrades: true, watchOrderBook: true, watchOHLCV: true },
  watchTrades: vi.fn(),
  unsubscribe: vi.fn(async () => {}),
  fetchTrades: vi.fn(async () => [{ id: 'rest', price: 1, amount: 1 }]),
};

vi.mock('../providers/ccxtServerProvider', () => ({
  createCCXTServerProvider: () => ({
    getWebSocketInstance: async () => proxy,
    getMetadataInstance: async () => proxy,
    disconnectWebSocket: async () => {},
  }),
}));

const KEY = 'binance:spot:BTC/USDT:trades';
const provider = { id: 'p1', type: 'ccxt-server', config: { serverUrl: 'http://localhost:3001' } };

/** Stores of the current test, stopped after it so no stream leaks into the next. */
const stores: Array<{ getState: () => DataProviderStore }> = [];

function makeStore() {
  const updateTrades = vi.fn();
  const store = create<DataProviderStore>()(immer((set, get, api) => ({
    providers: { p1: provider },
    activeSubscriptions: {
      [KEY]: {
        key: { exchange: 'binance', symbol: 'BTC/USDT', dataType: 'trades', market: 'spot' },
        subscriberCount: 1,
        subscribers: ['w1'],
        method: 'websocket',
        isActive: false,
        lastUpdate: 0,
        providerId: 'p1',
      },
    },
    dataFetchSettings: { method: 'websocket', restIntervals: { trades: 1000, candles: 5000, orderbook: 500, balance: 30000, ticker: 600000 } },
    getProviderForExchange: () => provider,
    getSubscriptionKey: (exchange: string, symbol: string, dataType: string, _tf?: string, market = 'spot') =>
      `${exchange}:${market}:${symbol}:${dataType}`,
    selectOptimalOrderBookMethod: () => ({ selectedMethod: 'watchOrderBook' }),
    updateTrades,
    updateCandles: vi.fn(),
    updateOrderBook: vi.fn(),
    updateBalance: vi.fn(),
    ...createFetchingActions(set, get, api),
  }) as unknown as DataProviderStore));
  stores.push(store);
  return { store, updateTrades, sub: () => store.getState().activeSubscriptions[KEY] };
}

/** watchTrades stand-in: records the callbacks, resolves with `id` or rejects. */
type Callback = (payload: unknown) => void;
const streams: Array<{ onData: Callback; onError: Callback }> = [];
const watchResolving = (id: string) => async (_symbol: string, onData: Callback, onError: Callback) => {
  streams.push({ onData, onError });
  return id;
};
const watchRejecting = async () => {
  throw new Error('Subscription ack timeout');
};

describe('fetchingActions socket streams (#68)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    streams.length = 0;
    proxy.watchTrades.mockReset();
    proxy.unsubscribe.mockClear();
    proxy.fetchTrades.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const store of stores.splice(0)) store.getState().stopDataFetching(KEY);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('streams over the socket, applies payload data and unsubscribes on stop', async () => {
    const { store, updateTrades } = makeStore();
    proxy.watchTrades.mockImplementation(watchResolving('sid-1'));

    await store.getState().startDataFetching(KEY);
    await vi.advanceTimersByTimeAsync(0);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(1);

    streams[0].onData({ subscriptionId: 'sid-1', data: [{ id: 't1' }] });
    expect(updateTrades).toHaveBeenCalledWith('binance', 'BTC/USDT', [{ id: 't1' }], 'spot');

    store.getState().stopDataFetching(KEY);
    expect(proxy.unsubscribe).toHaveBeenCalledWith('sid-1');
    streams[0].onData({ subscriptionId: 'sid-1', data: [{ id: 't2' }] });
    expect(updateTrades).toHaveBeenCalledTimes(1);
  });

  it('retries 1 s, 2 s, 4 s, then polls REST and returns to the socket when it recovers', async () => {
    const { store, sub } = makeStore();
    proxy.watchTrades.mockImplementation(watchRejecting);

    await store.getState().startDataFetching(KEY);
    await vi.advanceTimersByTimeAsync(0);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(3);
    expect(sub().isFallback).toBeFalsy();
    await vi.advanceTimersByTimeAsync(4000);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(4);

    // Fourth failure: REST takes over and the UI sees the fallback.
    expect(sub().method).toBe('rest');
    expect(sub().isFallback).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(proxy.fetchTrades).toHaveBeenCalled();

    // A minute later the socket is tried again, and this time it works.
    proxy.watchTrades.mockImplementation(watchResolving('sid-2'));
    await vi.advanceTimersByTimeAsync(57_000);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(5);
    expect(sub().method).toBe('websocket');
    expect(sub().isFallback).toBe(false);
    expect(sub().intervalId).toBeUndefined();

    const polls = proxy.fetchTrades.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(proxy.fetchTrades.mock.calls.length).toBe(polls);
  });

  it('a transient server error keeps the stream; a fatal one resubscribes', async () => {
    const { store, sub } = makeStore();
    proxy.watchTrades.mockImplementation(watchResolving('sid-1'));
    await store.getState().startDataFetching(KEY);
    await vi.advanceTimersByTimeAsync(0);

    streams[0].onError({ subscriptionId: 'sid-1', error: 'timeout', fatal: false, retryInMs: 1000 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(1);
    expect(sub().isFallback).toBeFalsy();

    streams[0].onError({ subscriptionId: 'sid-1', error: 'bad symbol', fatal: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(2);
  });

  it('a stop before the ack unsubscribes the stream once it is acknowledged', async () => {
    const { store } = makeStore();
    let ack!: (id: string) => void;
    proxy.watchTrades.mockImplementation(() => new Promise<string>((resolve) => { ack = resolve; }));
    await store.getState().startDataFetching(KEY);
    await vi.advanceTimersByTimeAsync(0);

    store.getState().stopDataFetching(KEY);
    expect(proxy.unsubscribe).not.toHaveBeenCalled();
    ack('sid-late');
    await vi.advanceTimersByTimeAsync(0);
    expect(proxy.unsubscribe).toHaveBeenCalledWith('sid-late');
  });

  it('a stopped stream does not retry', async () => {
    const { store } = makeStore();
    proxy.watchTrades.mockImplementation(watchRejecting);
    await store.getState().startDataFetching(KEY);
    await vi.advanceTimersByTimeAsync(0);
    store.getState().stopDataFetching(KEY);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(proxy.watchTrades).toHaveBeenCalledTimes(1);
    expect(proxy.fetchTrades).not.toHaveBeenCalled();
  });
});
