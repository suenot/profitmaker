// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USD_PRICE_TTL_MS, usdPriceKey, useUsdUnitPrices, type UsdUnitPrice } from './userBalancePricing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Asset = { exchange: string; currency: string };

let host: HTMLDivElement;
let root: Root;
let latest: ReadonlyMap<string, UsdUnitPrice> = new Map();
const getListedSpotMarkets = vi.fn(async () => new Set(['BTC/USDT', 'ETH/USDT']));
const getTickerWithRefresh = vi.fn(async (_exchange: string, symbol: string) => ({
  symbol,
  timestamp: 0,
  bid: symbol.startsWith('BTC') ? 60_000 : 3_000,
  ask: 0,
}));

function Harness({ assets }: { assets: Asset[] }) {
  latest = useUsdUnitPrices(assets, getListedSpotMarkets, getTickerWithRefresh);
  return null;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

async function render(assets: Asset[]) {
  await act(async () => {
    root.render(<Harness assets={assets} />);
  });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('useUsdUnitPrices (#87)', () => {
  it('takes one price per (exchange, currency), whatever the wallets or amounts', async () => {
    await render([
      { exchange: 'bybit', currency: 'BTC' },
      { exchange: 'Bybit', currency: 'btc' },
      { exchange: 'bybit', currency: 'USDT' },
    ]);
    expect(getTickerWithRefresh).toHaveBeenCalledTimes(1);
    expect(latest.get(usdPriceKey('bybit', 'BTC'))).toMatchObject({ price: 60_000, loading: false });
    expect(latest.has(usdPriceKey('bybit', 'USDT'))).toBe(false);
  });

  it('does not refetch when balances change but the assets stay the same', async () => {
    await render([{ exchange: 'bybit', currency: 'BTC' }]);
    await render([{ exchange: 'bybit', currency: 'BTC' }]);
    await render([{ exchange: 'bybit', currency: 'BTC' }, { exchange: 'bybit', currency: 'BTC' }]);
    expect(getTickerWithRefresh).toHaveBeenCalledTimes(1);
  });

  it('re-takes an expired price and keeps the old one on screen meanwhile', async () => {
    await render([{ exchange: 'bybit', currency: 'BTC' }]);
    let release: () => void = () => {};
    getTickerWithRefresh.mockImplementationOnce(
      (_exchange: string, symbol: string) =>
        new Promise((resolve) => {
          release = () => resolve({ symbol, timestamp: 0, bid: 61_000, ask: 0 });
        }),
    );
    await act(async () => {
      vi.advanceTimersByTime(USD_PRICE_TTL_MS);
    });
    await flush();
    expect(latest.get(usdPriceKey('bybit', 'BTC'))).toMatchObject({ price: 60_000, refreshing: true, loading: false });
    release();
    await flush();
    expect(getTickerWithRefresh).toHaveBeenCalledTimes(2);
    expect(latest.get(usdPriceKey('bybit', 'BTC'))).toMatchObject({ price: 61_000, loading: false });
  });

  it('drops prices of assets no longer shown', async () => {
    await render([{ exchange: 'bybit', currency: 'BTC' }, { exchange: 'bybit', currency: 'ETH' }]);
    expect(latest.size).toBe(2);
    await render([{ exchange: 'bybit', currency: 'ETH' }]);
    expect([...latest.keys()]).toEqual([usdPriceKey('bybit', 'ETH')]);
  });
});
