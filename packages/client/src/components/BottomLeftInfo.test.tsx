// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemorySnapshotStore } from './portfolio/portfolioSnapshotStore';
import { HOUR_US, localDayStartUs, nowUs } from './portfolio/portfolioHistory';

const h = vi.hoisted(() => ({
  provider: {
    initializeBalanceData: vi.fn(async () => ({ balances: [], timestamp: Date.now() })),
    getTickerWithRefresh: vi.fn(async () => ({ bid: 50_000 })),
    getSymbolsForExchange: vi.fn(async () => ['BTC/USDT']),
    activeProviderId: 'p1',
  },
  balanceMap: {} as Record<string, Record<string, { timestamp: number; balances: { currency: string; free: number; used: number; total: number }[] }>>,
  user: { users: [{ id: 'u1', email: 'a@b.c', accounts: [{ id: 'acc1', exchange: 'binance' }] }], activeUserId: 'u1' },
  store: null as null | ReturnType<typeof createMemorySnapshotStore>,
}));

vi.mock('../store/dataProviderSelectors', () => ({
  useDataProviderPick: () => h.provider,
  useBalanceMap: () => h.balanceMap,
}));
vi.mock('../store/userStore', () => ({ useUserStore: () => h.user }));
vi.mock('./portfolio/portfolioSnapshotStore', async (orig) => ({
  ...(await orig<typeof import('./portfolio/portfolioSnapshotStore')>()),
  getSnapshotStore: () => h.store,
}));

import BottomLeftInfo from './BottomLeftInfo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('BottomLeftInfo balance footer (#39)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    h.store = createMemorySnapshotStore();
    h.provider.initializeBalanceData.mockClear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const settle = async () => {
    for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); });
  };

  it("shows the USD total and today's change, and stores the hourly snapshot", async () => {
    const fresh = Date.now();
    h.balanceMap = {
      acc1: {
        trading: { timestamp: fresh, balances: [{ currency: 'BTC', free: 0.02, used: 0, total: 0.02 }] },
        funding: { timestamp: fresh, balances: [{ currency: 'USDT', free: 500, used: 0, total: 500 }] },
      },
    };
    const yesterdayClose = localDayStartUs(nowUs()) - HOUR_US;
    await h.store!.add('u1', { ts_us: yesterdayClose, total_usd: 1_000 });

    await act(async () => root.render(<BottomLeftInfo />));
    await settle();

    const footer = host.querySelector('[aria-label="Portfolio balance"]');
    expect(footer?.textContent).toBe('1,500.00 USD|Today +500.00 USD (+50.00%)');
    expect(h.provider.initializeBalanceData).not.toHaveBeenCalled();
    const saved = await h.store!.list('u1', yesterdayClose + 1);
    expect(saved).toHaveLength(1);
    expect(saved[0].total_usd).toBe(1_500);
    expect(Number.isInteger(saved[0].ts_us)).toBe(true);
  });

  it('reads missing balances itself and stays hidden until they arrive', async () => {
    h.balanceMap = {};
    await act(async () => root.render(<BottomLeftInfo />));
    await settle();
    expect(host.querySelector('[aria-label="Portfolio balance"]')).toBeNull();
    expect(h.provider.initializeBalanceData.mock.calls).toEqual([
      ['acc1', 'trading'],
      ['acc1', 'funding'],
    ]);
  });
});
