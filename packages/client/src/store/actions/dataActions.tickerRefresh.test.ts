import { describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import type { DataProviderStore } from '../types';
import { createDataActions, TICKER_MAX_AGE_MS, TICKER_STALE_LIMIT_MS } from './dataActions';

// getTickerWithRefresh prices balances in USD (#80): it must not serve a
// ticker older than TICKER_MAX_AGE_MS while a refetch can succeed, and on a
// failed refetch it may serve a recent one only when marked stale.

const cachedTicker = (ageMs: number) => ({
  symbol: 'BTC/USDT',
  timestamp: Date.now() - ageMs,
  bid: 60_000,
  ask: 60_010,
  lastUpdate: Date.now() - ageMs,
});

function makeStore(ageMs: number | null, fetchResult: () => Promise<unknown>) {
  const initializeTickerData = vi.fn(fetchResult);
  const store = create<DataProviderStore>()(immer((set, get, api) => ({
    marketData: {
      ticker: ageMs === null ? {} : { binance: { spot: { 'BTC/USDT': cachedTicker(ageMs) } } },
    },
    ...(createDataActions as any)(set, get, api),
    initializeTickerData,
  }) as unknown as DataProviderStore));
  return { store, initializeTickerData };
}

const fresh = { symbol: 'BTC/USDT', timestamp: 1, bid: 61_000, ask: 61_010 };
const fail = () => Promise.reject(new Error('network'));

describe('getTickerWithRefresh freshness (#80)', () => {
  it('serves a cached ticker younger than TICKER_MAX_AGE_MS without a fetch', async () => {
    const { store, initializeTickerData } = makeStore(TICKER_MAX_AGE_MS / 2, () => Promise.resolve(fresh));
    const ticker = await store.getState().getTickerWithRefresh('binance', 'BTC/USDT', 'spot', false);
    expect(ticker?.bid).toBe(60_000);
    expect(ticker?.stale).toBeUndefined();
    expect(initializeTickerData).not.toHaveBeenCalled();
  });

  it('refetches a ticker older than TICKER_MAX_AGE_MS', async () => {
    const { store, initializeTickerData } = makeStore(TICKER_MAX_AGE_MS + 1_000, () => Promise.resolve(fresh));
    const ticker = await store.getState().getTickerWithRefresh('binance', 'BTC/USDT', 'spot', false);
    expect(initializeTickerData).toHaveBeenCalledOnce();
    expect(ticker).toEqual(fresh);
  });

  it('on a failed refetch serves a recent cached ticker marked stale', async () => {
    const { store } = makeStore(TICKER_STALE_LIMIT_MS / 2, fail);
    const ticker = await store.getState().getTickerWithRefresh('binance', 'BTC/USDT', 'spot', false);
    expect(ticker?.bid).toBe(60_000);
    expect(ticker?.stale).toBe(true);
  });

  it('on a failed refetch drops a ticker older than TICKER_STALE_LIMIT_MS', async () => {
    const { store } = makeStore(TICKER_STALE_LIMIT_MS + 1_000, fail);
    expect(await store.getState().getTickerWithRefresh('binance', 'BTC/USDT', 'spot', false)).toBeNull();
  });

  it('returns null when nothing is cached and the fetch fails', async () => {
    const { store } = makeStore(null, fail);
    expect(await store.getState().getTickerWithRefresh('binance', 'BTC/USDT', 'spot', false)).toBeNull();
  });
});
