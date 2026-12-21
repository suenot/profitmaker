import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import { createPortfolio } from '../portfolio/service';
import UserBalancesBody from './userbalances/UserBalances';
import UserBalancesSettings from './userbalances/UserBalancesSettings';
import { legacyUserBalancesConfig, readUserBalancesConfig } from './userbalances/config';
import { balanceRows, byAccount, sortRows, withoutSmall } from './userbalances/model';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

const A1: ExchangeAccount = { id: 'a1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const A2: ExchangeAccount = { id: 'a2', exchange: 'bybit', label: null, read_only: true, access_level: 'read', shared: false };
const bal = (acc: string, rows: [string, number, number?][]) => ({
  account_id: acc, exchange: 'binance', wallet: null, ts_us: 1, ts_precision: 'ms',
  balances: rows.map(([currency, total, used = 0]) => ({ currency, free: total - used, used, total })),
});

function fakeBus() {
  return vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'account.balances') {
      const acc = input.account_id as string;
      if (input.wallet === 'funding') return bal(acc, [['USDC', 25]]);
      if (input.market === 'futures') return acc === 'a1' ? bal(acc, [['USDT', 50]]) : bal(acc, [['ETH', 1]]);
      return acc === 'a1' ? bal(acc, [['BTC', 0.2, 0.05], ['USDT', 100], ['DUST', 1]]) : bal(acc, [['ETH', 1]]);
    }
    if (name === 'market.symbols') return { exchange: input.exchange, market: 'spot', symbols: ['BTC/USDT', 'DUST/USDT', 'ETH/USDT'] };
    if (name === 'market.ticker') return { bid: input.symbol === 'BTC/USDT' ? 1000 : input.symbol === 'ETH/USDT' ? 300 : 0.5 };
    throw new Error(name);
  });
}

async function settle() {
  for (let i = 0; i < 6; i++) await tick();
  flush();
}

function setup(config: Record<string, unknown> = {}, accounts: ExchangeAccount[] = [A1, A2]) {
  const portfolio = createPortfolio({ bus: { query: fakeBus(), accounts: () => accounts, accountsOwner: () => 'u1' } as never, owner: () => 'u1', signedIn: () => true });
  const f = fakeData();
  const { env, writes } = envFor('userBalances', config, f.data, { portfolio });
  render(() => <UserBalancesBody {...env} />);
  return { writes, portfolio };
}

const rowKeys = () => [...document.querySelectorAll('[data-pm-balance-row]')].map((e) => e.getAttribute('data-pm-balance-row'));

describe('User Balances body', () => {
  it('lists every balance of every account and wallet once, by USD value, with the account name and the total', async () => {
    setup();
    await settle();
    // a2's derivatives read repeats its spot wallet (a unified account): ETH counts once.
    expect(rowKeys()).toEqual(['a2:spot:ETH', 'a1:spot:BTC', 'a1:spot:USDT', 'a1:derivatives:USDT', 'a1:funding:USDC', 'a2:funding:USDC', 'a1:spot:DUST']);
    const btc = document.querySelector('[data-pm-balance-row="a1:spot:BTC"]')!.textContent!;
    expect(btc).toContain('binance • Paper Binance');
    expect(btc).toContain('0.15');
    expect(btc).toContain('0.05');
    expect(btc).toContain('$200.00');
    // 200 + 300 + 100 + 50 + 25 + 25 + 0.5
    expect(document.querySelector('[data-pm-user-balances-total]')!.textContent).toContain('$700.50');
  });

  it('shows one account, hides the dust, groups by account and searches', async () => {
    setup({ accountId: 'a1', hideSmall: true, smallUsd: 1, groupByAccount: true });
    await settle();
    expect(rowKeys()).toEqual(['a1:spot:BTC', 'a1:spot:USDT', 'a1:derivatives:USDT', 'a1:funding:USDC']);
    expect(screen.getByText('1 balances under $1 hidden')).toBeTruthy();
    expect([...document.querySelectorAll('[data-pm-balance-section]')].map((e) => e.getAttribute('data-pm-balance-section'))).toEqual(['a1']);
    // The total still counts the dust.
    expect(document.querySelector('[data-pm-user-balances-total]')!.textContent).toContain('$375.50');
    fireEvent.input(screen.getByLabelText('Search balances'), { target: { value: 'usd' } });
    flush();
    expect(rowKeys()).toEqual(['a1:spot:USDT', 'a1:derivatives:USDT', 'a1:funding:USDC']);
    fireEvent.input(screen.getByLabelText('Search balances'), { target: { value: 'zzz' } });
    flush();
    expect(screen.getByText('No matching balances found')).toBeTruthy();
  });

  it('sorts by a column and draws a pie by asset', async () => {
    setup();
    await settle();
    fireEvent.click(screen.getByLabelText('Sort by Asset'));
    flush();
    expect(rowKeys().slice(0, 2)).toEqual(['a1:spot:BTC', 'a1:spot:DUST']);
    cleanup();
    setup({ displayType: 'pie' });
    await settle();
    expect(document.querySelector('[data-pm-user-balances-pie] [data-pm-portfolio-donut]')).toBeTruthy();
  });

  it('saves the settings in the config', () => {
    const f = fakeData();
    const portfolio = { owner: () => 'u1', accounts: () => [A1, A2], signedIn: () => true };
    const { env, writes } = envFor('userBalances', {}, f.data, { portfolio: portfolio as never });
    render(() => <UserBalancesSettings {...env} />);
    flush();
    const display = screen.getByLabelText('Display type') as HTMLSelectElement;
    display.selectedIndex = 1;
    fireEvent.change(display);
    fireEvent.click(screen.getByRole('switch', { name: 'Hide small amounts' }));
    flush();
    expect(writes).toEqual([{ displayType: 'pie' }, { hideSmall: true }]);
  });

  it('reads the config and the React settings', () => {
    expect(readUserBalancesConfig({ displayType: 'bars', smallUsd: -1 })).toEqual({ accountId: 'all', displayType: 'table', groupByAccount: false, showTotal: true, hideSmall: false, smallUsd: 1 });
    expect(legacyUserBalancesConfig({ hideSmallAmounts: true, smallAmountThreshold: -2, selectedAccountId: '' })).toEqual({ hideSmall: true });
  });

  it('values, filters, sorts and groups rows', () => {
    const h = (accountId: string, currency: string, total: number) => ({ key: `${accountId}:${currency}`, accountId, label: accountId, exchange: 'binance', wallet: 'spot' as const, currency, total, free: total, used: 0 });
    const { rows, total } = balanceRows([h('a', 'BTC', 1), h('a', 'XYZ', 5), h('b', 'USDT', 10)], (x) => (x.currency === 'XYZ' ? { loading: false } : { value: x.currency === 'BTC' ? 90 : 10, loading: false }));
    expect(total).toEqual({ usd: 100, loading: false, stale: false, unpriced: 1 });
    expect(rows.map((r) => r.share)).toEqual([90, 0, 10]);
    expect(withoutSmall(rows, 20).map((r) => r.h.currency)).toEqual(['BTC', 'XYZ']);
    expect(sortRows(rows, { key: 'usd', desc: true }).map((r) => r.h.currency)).toEqual(['BTC', 'USDT', 'XYZ']);
    expect(byAccount(rows).map((s) => [s.accountId, s.usd, s.rows.length])).toEqual([['a', 90, 2], ['b', 10, 1]]);
  });
});
