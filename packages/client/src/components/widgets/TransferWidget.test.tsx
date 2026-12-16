// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransferAccounts } from '@profitmaker/types';

const transferAccounts = vi.fn();
const fetchTransferBalances = vi.fn();
const transferFunds = vi.fn();
vi.mock('../../store/dataProviderSelectors', () => ({
  useDataProviderPick: () => ({ transferAccounts, fetchTransferBalances, transferFunds }),
}));

vi.mock('../../store/userStore', () => ({
  useUserStore: () => ({
    users: [{ id: 'u1', accounts: [{ id: 'a1', exchange: 'binance', label: 'Main' }] }],
    activeUserId: 'u1',
  }),
}));

import TransferWidget from './TransferWidget';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const wallets: TransferAccounts = {
  supported: true,
  accounts: [
    { id: 'spot', label: 'Spot' },
    { id: 'funding', label: 'Funding' },
    { id: 'linear', label: 'USD-margined futures' },
  ],
};
const balancesOf: Record<string, Record<string, number>> = {
  spot: { USDT: 120.5, BTC: 0.01 },
  funding: { USDT: 3 },
  linear: {},
};

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mount(): Promise<void> {
  await act(async () => {
    root.render(<TransferWidget widgetId="w1" />);
  });
  await flush();
}

const byText = (text: string): HTMLButtonElement => {
  const el = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === text);
  if (!el) throw new Error(`no button "${text}"`);
  return el;
};

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
  });
  await flush();
}

async function typeAmount(value: string): Promise<void> {
  const input = container.querySelector('input[aria-label="Amount"]') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  transferAccounts.mockReset().mockResolvedValue(wallets);
  fetchTransferBalances.mockReset().mockImplementation(async (_acc: string, wallet: string) => balancesOf[wallet] ?? {});
  transferFunds.mockReset().mockImplementation(async (_acc: string, req: Record<string, unknown>) => ({ id: 'T1', status: 'ok', ...req }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('TransferWidget', () => {
  it('shows the wallets and the balances of both sides', async () => {
    await mount();
    expect(transferAccounts).toHaveBeenCalledWith('a1');
    expect(fetchTransferBalances).toHaveBeenCalledWith('a1', 'spot');
    expect(fetchTransferBalances).toHaveBeenCalledWith('a1', 'funding');
    const text = container.textContent ?? '';
    expect(text).toContain('Available: 120.5 USDT');
    expect(text).toContain('In Funding: 3 USDT');
  });

  it('transfers only after the confirmation', async () => {
    await mount();
    await click(byText('Max'));
    await click(byText('Transfer'));
    expect(transferFunds).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Move 120.5 USDT from Spot to Funding on Main (binance).');

    const dialogButtons = Array.from(document.body.querySelectorAll('[role="alertdialog"] button'));
    const confirm = dialogButtons.find(b => b.textContent?.trim() === 'Transfer') as HTMLButtonElement;
    await click(confirm);

    expect(transferFunds).toHaveBeenCalledTimes(1);
    expect(transferFunds).toHaveBeenCalledWith('a1', { code: 'USDT', amount: 120.5, fromAccount: 'spot', toAccount: 'funding' });
    expect(container.textContent).toContain('Moved 120.5 USDT from Spot to Funding · id T1 · ok');
  });

  it('does nothing when the confirmation is cancelled', async () => {
    await mount();
    await click(byText('Max'));
    await click(byText('Transfer'));
    await click(byText('Cancel'));
    expect(transferFunds).not.toHaveBeenCalled();
  });

  it('blocks an amount above the balance', async () => {
    await mount();
    await typeAmount('150');
    expect(container.textContent).toContain('More than available');
    expect(byText('Transfer').disabled).toBe(true);
  });

  it('swaps source and target', async () => {
    await mount();
    await click(container.querySelector('button[aria-label="Swap wallets"]') as HTMLButtonElement);
    expect((container.querySelector('#transfer-from') as HTMLSelectElement).value).toBe('funding');
    expect((container.querySelector('#transfer-to') as HTMLSelectElement).value).toBe('spot');
    expect(container.textContent).toContain('Available: 3 USDT');
  });

  it('says so when the exchange has no transfers', async () => {
    transferAccounts.mockResolvedValue({ supported: false, accounts: [] });
    await mount();
    expect(container.textContent).toContain('Transfers not available');
    expect(fetchTransferBalances).not.toHaveBeenCalled();
  });

  it('shows the exchange error and keeps the form', async () => {
    transferFunds.mockRejectedValue(new Error('binance {"code":-5013,"msg":"Asset transfer failed: insufficient balance"}'));
    await mount();
    await click(byText('Max'));
    await click(byText('Transfer'));
    const confirm = Array.from(document.body.querySelectorAll('[role="alertdialog"] button')).find(
      b => b.textContent?.trim() === 'Transfer',
    ) as HTMLButtonElement;
    await click(confirm);
    expect(container.textContent).toContain('Asset transfer failed: insufficient balance');
  });
});
