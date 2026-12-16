// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FuturesStats } from '@profitmaker/types';

const fetchFuturesStats = vi.fn();
vi.mock('../../store/dataProviderSelectors', () => ({
  useDataProviderPick: () => ({ fetchFuturesStats }),
}));

let group: { exchange?: string; tradingPair?: string } | undefined = { exchange: 'binance', tradingPair: 'BTC/USDT' };
vi.mock('../../store/groupStore', () => ({
  useGroupStore: () => ({
    getGroupById: () => group,
    selectedGroupId: 'g1',
    getTransparentGroup: () => group,
  }),
}));

import FuturesStatsWidget from './FuturesStatsWidget';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW_MS = Date.UTC(2026, 11, 16, 10, 0, 0);
const H_US = 3_600_000_000;

const swap: FuturesStats = {
  symbol: 'BTC/USDT:USDT',
  requestedSymbol: 'BTC/USDT',
  kind: 'swap',
  base: 'BTC',
  quote: 'USDT',
  linear: true,
  contractSize: 1,
  markPrice: 100_000,
  indexPrice: 99_950,
  change24hPercent: -2.29,
  volume24hQuote: 17_666_697_015,
  fundingRate: 0.0001,
  fundingIntervalHours: 8,
  nextFundingUs: NOW_MS * 1000 + 5 * H_US + 27 * 60_000_000 + 3_000_000,
  openInterest: 110_361.579,
  openInterestValue: 4_913_396_304,
  asOfUs: NOW_MS * 1000,
  unsupported: [],
  failed: [],
};

let container: HTMLDivElement;
let root: Root;

async function mount(): Promise<void> {
  await act(async () => {
    root.render(<FuturesStatsWidget widgetId="w1" />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
  group = { exchange: 'binance', tradingPair: 'BTC/USDT' };
  fetchFuturesStats.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('FuturesStatsWidget', () => {
  it('shows funding, countdown, open interest and basis of the perpetual', async () => {
    fetchFuturesStats.mockResolvedValue(swap);
    await mount();

    expect(fetchFuturesStats).toHaveBeenCalledWith('binance', 'BTC/USDT');
    const text = container.textContent ?? '';
    expect(text).toContain('BTC/USDT:USDT');
    expect(text).toContain('Perpetual');
    expect(text).toContain('+0.0100%');
    expect(text).toContain('every 8h · +10.95% a year');
    expect(text).toContain('05:27:03');
    expect(text).toContain('4.91B USDT');
    expect(text).toContain('110.36K BTC');
    expect(text).toContain('basis +0.050%');
    expect(text).toContain('−2.29%');
    expect(text).toContain('Positive funding: longs pay shorts.');
  });

  it('shows expiry instead of funding for a dated future', async () => {
    fetchFuturesStats.mockResolvedValue({
      ...swap,
      symbol: 'BTC/USDT:USDT-261226',
      kind: 'future',
      fundingRate: undefined,
      nextFundingUs: undefined,
      expiryUs: NOW_MS * 1000 + 10 * 24 * H_US,
    });
    await mount();
    const text = container.textContent ?? '';
    expect(text).toContain('Dated future');
    expect(text).toContain('in 10d 0h · no funding');
    expect(text).not.toContain('Next funding');
  });

  it('says what the exchange does not offer', async () => {
    fetchFuturesStats.mockResolvedValue({ ...swap, openInterest: undefined, openInterestValue: undefined, unsupported: ['openInterest'] });
    await mount();
    expect(container.textContent).toContain('Not offered by binance');
  });

  it('shows the server reason when the pair has no derivatives market', async () => {
    fetchFuturesStats.mockRejectedValue(new Error('Server error 404: binance has no perpetual or futures market for FOO/BAR'));
    await mount();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('binance has no perpetual or futures market for FOO/BAR');
  });

  it('asks for a pair when the group has none', async () => {
    group = { exchange: 'binance' };
    await mount();
    expect(container.textContent).toContain('Choose an exchange and a pair in the group.');
    expect(fetchFuturesStats).not.toHaveBeenCalled();
  });
});
