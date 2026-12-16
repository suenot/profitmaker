// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const provider = vi.hoisted(() => ({
  subscribe: async () => ({ success: true }),
  unsubscribe: () => undefined,
  initializeOrderBookData: async () => undefined,
  activeProviderId: 'p1',
}));

const book = vi.hoisted(() => ({
  timestamp: 1,
  bids: [
    { price: 100.07, amount: 1 },
    { price: 100.02, amount: 2 },
    { price: 99.95, amount: 4 },
  ],
  asks: [
    { price: 100.12, amount: 1 },
    { price: 100.18, amount: 2 },
    { price: 100.31, amount: 1 },
  ],
}));

vi.mock('../../store/dataProviderSelectors', () => ({
  useDataProviderPick: () => provider,
  useOrderBookSlice: () => book,
  useActiveSubscriptions: () => [],
}));

vi.mock('../../store/groupStore', () => ({
  useGroupStore: () => ({
    getGroupById: () => ({ exchange: 'binance', tradingPair: 'BTC/USDT', market: 'spot' }),
    selectedGroupId: 'g1',
    getTransparentGroup: () => undefined,
  }),
}));

vi.mock('../../hooks/useWidgetLook', () => ({
  useWidgetLook: () => ({ book: 'classic', tape: 'classic', rowHeight: 20 }),
}));

// jsdom has no layout: give charts a fixed size instead of measuring.
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children as React.ReactElement<{ width: number; height: number }>, { width: 600, height: 300 }),
  };
});

// jsdom has no layout, so render every row instead of the visible window.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 20,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 20, size: 20 })),
  }),
}));

import { OrderBookHeaderActions, OrderBookWidgetV2 } from './OrderBookWidget';
import { useOrderBookWidgetsStore } from '../../store/orderBookWidgetStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const W = 'orderbook-43';
let host: HTMLDivElement;
let root: Root;

const prices = () => [...host.querySelectorAll('.font-mono.leading-none:first-child')].map((el) => el.textContent);

async function render() {
  await act(async () => {
    root.render(<OrderBookWidgetV2 widgetId={W} />);
  });
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  useOrderBookWidgetsStore.setState({ widgets: {} });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('OrderBookWidget price grouping (#43)', () => {
  it('shows the raw book, then groups it by the step picked in the header', async () => {
    await render();
    const select = host.querySelector('select[aria-label="Price grouping"]') as HTMLSelectElement;
    expect(select).toBeTruthy();
    expect([...select.options].slice(0, 4).map((o) => o.textContent)).toEqual(['0.01', '0.02', '0.05', '0.1']);
    // Asks print best at the bottom, against the spread.
    expect(prices()).toEqual(['100.31', '100.18', '100.12', '100.07', '100.02', '99.95']);

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, '10');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(useOrderBookWidgetsStore.getState().getWidget(W).groupMultiplier).toBe(10);
    // Asks round up, bids round down: 100.12 and 100.18 share the 100.2 row.
    expect(prices()).toEqual(['100.4', '100.2', '100.0', '99.9']);
    expect(host.textContent).toContain('3.0000');
  });

  it('switches to the depth chart from the title bar and back (#44)', async () => {
    await act(async () => {
      root.render(
        <>
          <OrderBookHeaderActions widgetId={W} />
          <OrderBookWidgetV2 widgetId={W} />
        </>,
      );
    });
    const depthButton = host.querySelector('button[aria-label="Depth chart"]') as HTMLButtonElement;
    expect(depthButton.getAttribute('aria-pressed')).toBe('false');
    await act(async () => depthButton.click());
    expect(useOrderBookWidgetsStore.getState().getWidget(W).view).toBe('depth');
    expect(depthButton.getAttribute('aria-pressed')).toBe('true');

    const chart = host.querySelector('[aria-label="Depth chart"]:not(button)');
    expect(chart).toBeTruthy();
    // Window is the shorter reach from the mid (100.095): bids reach 0.145, asks 0.215,
    // so every bid is in and the 100.31 ask is out.
    expect(chart!.textContent).toContain('Bids 7.0000');
    expect(chart!.textContent).toContain('Asks 3.0000');
    expect(host.querySelectorAll('.recharts-area-area')).toHaveLength(2);
    expect(prices()).toEqual([]);

    await act(async () => (host.querySelector('button[aria-label="Order book"]') as HTMLButtonElement).click());
    expect(prices()).toHaveLength(6);
  });
});
