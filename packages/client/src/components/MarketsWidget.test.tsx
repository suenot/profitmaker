// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getMarketsForExchange = vi.fn<(exchange: string) => Promise<string[]>>();
vi.mock('../store/dataProviderSelectors', () => ({
  useDataProviderPick: () => ({
    getMarketsForExchange,
    getAllSupportedExchanges: () => ['binance', 'bybit'],
  }),
}));
vi.mock('../store/userStore', () => ({
  useUserStore: () => ({ users: [], activeUserId: null }),
}));
vi.mock('../store/groupStore', () => {
  const state = {
    selectedGroupId: null,
    getTransparentGroup: () => ({ id: 'transparent' }),
    setInstrument: () => {},
    groups: [],
  };
  return { useGroupStore: (pick: (s: typeof state) => unknown) => pick(state) };
});

import { MarketsWidget } from './MarketsWidget';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Deferred = { resolve: (markets: string[]) => void; reject: (err: Error) => void };

let container: HTMLDivElement;
let root: Root;
let pending: Record<string, Deferred>;

function button(text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

/** Opens the exchange dropdown and picks one, the way a user does. */
async function pick(exchange: string, current: string): Promise<void> {
  await act(async () => {
    button(current).click();
  });
  await act(async () => {
    button(exchange).click();
  });
}

async function settle(exchange: string, outcome: string[] | Error): Promise<void> {
  await act(async () => {
    if (outcome instanceof Error) pending[exchange].reject(outcome);
    else pending[exchange].resolve(outcome);
    await Promise.resolve();
  });
}

beforeEach(async () => {
  pending = {};
  getMarketsForExchange.mockReset();
  getMarketsForExchange.mockImplementation(
    (exchange) => new Promise((resolve, reject) => { pending[exchange] = { resolve, reject }; }),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<MarketsWidget />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('MarketsWidget exchange switch (#117)', () => {
  it('keeps the newest exchange when an older request answers last', async () => {
    await pick('binance', 'Select exchange...');
    await pick('bybit', 'binance');

    await settle('bybit', ['BTC/USDT']);
    await settle('binance', ['ETH/BTC', 'BNB/USDT']);

    expect(container.textContent).toContain('BTC/USDT');
    expect(container.textContent).not.toContain('ETH/BTC');
    expect(container.textContent).toContain('1 markets');
  });

  it('keeps loading while the newest request is still out', async () => {
    await pick('binance', 'Select exchange...');
    await pick('bybit', 'binance');

    await settle('binance', ['ETH/BTC']);

    expect(container.textContent).toContain('Loading markets...');
    expect(container.textContent).not.toContain('ETH/BTC');
  });

  it('ignores a failure of a request that was replaced', async () => {
    await pick('binance', 'Select exchange...');
    await pick('bybit', 'binance');

    await settle('bybit', ['BTC/USDT']);
    await settle('binance', new Error('binance is down'));

    expect(container.textContent).not.toContain('Could not load markets');
    expect(container.textContent).toContain('BTC/USDT');
  });
});
