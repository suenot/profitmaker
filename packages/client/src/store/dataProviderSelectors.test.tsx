// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDataProviderStore } from './dataProviderStore';
import {
  useActiveSubscriptions,
  useDataProviderPick,
  useOrderBookSlice,
  useTradesSlice,
} from './dataProviderSelectors';
import type { ActiveSubscription, Trade } from '../types/dataProviders';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const trade = (id: string, price: number): Trade =>
  ({ id, timestamp: Date.now(), price, amount: 1, side: 'buy' }) as Trade;

const subscription = (symbol: string, lastUpdate = 0): ActiveSubscription => ({
  key: { exchange: 'binance', symbol, dataType: 'trades', market: 'spot' },
  subscriberCount: 1,
  method: 'websocket',
  isActive: true,
  lastUpdate,
});

let container: HTMLDivElement;
let root: Root;
let initial: ReturnType<typeof useDataProviderStore.getState>;

beforeEach(() => {
  initial = useDataProviderStore.getState();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useDataProviderStore.setState(initial, true);
  vi.useRealTimers();
});

function renderCounting(Probe: React.FC<{ onRender: () => void }>) {
  const onRender = vi.fn();
  act(() => root.render(<Probe onRender={onRender} />));
  return onRender;
}

describe('data-provider selector hooks (#73)', () => {
  it('a trades reader re-renders on its own symbol only', () => {
    const renders = renderCounting(({ onRender }) => {
      onRender();
      const trades = useTradesSlice('binance', 'BTC/USDT');
      return <span>{trades.length}</span>;
    });
    expect(renders).toHaveBeenCalledTimes(1);

    act(() => useDataProviderStore.getState().updateTrades('binance', 'ETH/USDT', [trade('e1', 3000)]));
    act(() => useDataProviderStore.getState().updateOrderBook('binance', 'BTC/USDT', {
      symbol: 'BTC/USDT', bids: [{ price: 1, amount: 1 }], asks: [{ price: 2, amount: 1 }], timestamp: Date.now(),
    } as never));
    expect(renders).toHaveBeenCalledTimes(1);

    act(() => useDataProviderStore.getState().updateTrades('binance', 'BTC/USDT', [trade('b1', 90000)]));
    expect(renders).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe('1');
  });

  it('an empty slice is a stable value, so an idle reader does not loop', () => {
    const renders = renderCounting(({ onRender }) => {
      onRender();
      const trades = useTradesSlice('kraken', 'XBT/USD');
      const book = useOrderBookSlice('kraken', 'XBT/USD');
      return <span>{trades.length}:{book === null ? 'none' : 'book'}</span>;
    });
    act(() => useDataProviderStore.getState().updateTrades('binance', 'BTC/USDT', [trade('b1', 90000)]));
    expect(renders).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('0:none');
  });

  it('a component that picks actions does not re-render on market data', () => {
    const renders = renderCounting(({ onRender }) => {
      onRender();
      const { subscribe, unsubscribe } = useDataProviderPick('subscribe', 'unsubscribe');
      return <span>{typeof subscribe}{typeof unsubscribe}</span>;
    });
    act(() => useDataProviderStore.getState().updateTrades('binance', 'BTC/USDT', [trade('b1', 90000)]));
    act(() => useDataProviderStore.getState().updateTrades('binance', 'BTC/USDT', [trade('b2', 90001)]));
    expect(renders).toHaveBeenCalledTimes(1);
  });

  it('writes a subscription lastUpdate at most once a second', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    useDataProviderStore.setState((state) => {
      state.activeSubscriptions['binance:spot:BTC/USDT:trades'] = subscription('BTC/USDT');
    });
    const renders = renderCounting(({ onRender }) => {
      onRender();
      const list = useActiveSubscriptions();
      return <span>{list.length}</span>;
    });
    const update = (id: string) =>
      act(() => useDataProviderStore.getState().updateTrades('binance', 'BTC/USDT', [trade(id, 90000)]));
    const lastUpdate = () => useDataProviderStore.getState().activeSubscriptions['binance:spot:BTC/USDT:trades'].lastUpdate;

    update('t1'); // first data: 0 -> now, readers learn the stream is live
    expect(lastUpdate()).toBe(1_000_000);
    expect(renders).toHaveBeenCalledTimes(2);

    vi.setSystemTime(1_000_400);
    update('t2');
    update('t3');
    expect(lastUpdate()).toBe(1_000_000);
    expect(renders).toHaveBeenCalledTimes(2);

    vi.setSystemTime(1_001_000);
    update('t4');
    expect(lastUpdate()).toBe(1_001_000);
    expect(renders).toHaveBeenCalledTimes(3);
  });
});
