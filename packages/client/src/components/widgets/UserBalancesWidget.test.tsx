// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const providerMocks = vi.hoisted(() => ({
  initializeBalanceData: vi.fn(async () => undefined),
  subscribe: vi.fn(),
  getTickerWithRefresh: vi.fn(async () => null),
  getSymbolsForExchange: vi.fn(async () => []),
  updateBalance: vi.fn(),
  activeProviderId: 'p1',
}));

const balance = (currency: string, total: number) => ({ currency, free: total, used: 0, total });
const balanceMap = {
  a: { trading: { timestamp: 1, balances: [balance('USDT', 100)] } },
  b: { trading: { timestamp: 1, balances: [balance('USDC', 500)] } },
};

vi.mock('../../store/dataProviderSelectors', () => ({
  useDataProviderPick: () => providerMocks,
  useBalanceMap: () => balanceMap,
}));

vi.mock('../../store/userStore', () => {
  const state = {
    activeUserId: 'u1',
    users: [
      {
        id: 'u1',
        email: 'me@example.com',
        accounts: [
          { id: 'a', exchange: 'binance', label: 'Main' },
          { id: 'b', exchange: 'bybit', label: 'Hedge' },
        ],
      },
    ],
  };
  return { useUserStore: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state) };
});

import UserBalancesWidget from './UserBalancesWidget';
import { useUserBalancesWidgetStore } from '../../store/userBalancesWidgetStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const W = 'user-balances-46';
let host: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(<UserBalancesWidget widgetId={W} />);
  });
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  useUserBalancesWidgetStore.setState({ widgets: new Map() });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('UserBalancesWidget account filter and grouping (#46)', () => {
  it('loads and lists every account by default', async () => {
    await render();
    const fetched = providerMocks.initializeBalanceData.mock.calls.map((c) => (c as unknown[])[0]);
    expect(new Set(fetched)).toEqual(new Set(['a', 'b']));
    expect(host.textContent).toContain('USDT');
    expect(host.textContent).toContain('USDC');
    expect(host.textContent).toContain('2 accounts');
  });

  it('loads and lists only the picked account', async () => {
    useUserBalancesWidgetStore.getState().updateWidget(W, { selectedAccountId: 'b' });
    await render();
    const fetched = providerMocks.initializeBalanceData.mock.calls.map((c) => (c as unknown[])[0]);
    expect(new Set(fetched)).toEqual(new Set(['b']));
    expect(host.textContent).toContain('USDC');
    expect(host.textContent).not.toContain('USDT');
    expect(host.textContent).toContain('1 accounts');
  });

  it('splits the table into account sections, larger subtotal first', async () => {
    useUserBalancesWidgetStore.getState().updateWidget(W, { selectedAccountId: 'all', groupByAccount: true });
    await render();
    const text = host.textContent ?? '';
    const hedge = text.indexOf('bybit • Hedge');
    const main = text.indexOf('binance • Main');
    expect(hedge).toBeGreaterThan(-1);
    expect(main).toBeGreaterThan(hedge);
    expect(text.indexOf('USDC')).toBeGreaterThan(hedge);
    expect(text.indexOf('USDC')).toBeLessThan(main);
    expect(text.indexOf('USDT')).toBeGreaterThan(main);
  });
});
