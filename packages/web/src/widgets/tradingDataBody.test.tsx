import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { ConditionalOrder, ExchangeAccount, MyTrade, Order, Position } from '@profitmaker/types/contract';
import TradingDataBody from './tradingdata/TradingData';
import TradingDataSettings from './tradingdata/TradingDataSettings';
import { legacyTradingDataConfig, readTradingDataConfig } from './tradingdata/config';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

const A1: ExchangeAccount = { id: 'acc-7f3a', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const A2: ExchangeAccount = { id: 'acc-9c1d', exchange: 'bybit', label: null, read_only: true, access_level: 'read', shared: true };
const T0 = Date.parse('2026-12-18T12:00:00Z') * 1000;
const order = (id: string, o: Partial<Order> = {}): Order => ({
  exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', id, client_order_id: null, type: 'limit', side: 'buy', status: 'open', price: 80000, trigger_price: null,
  average: null, amount: 0.01, filled: 0, remaining: 0.01, cost: null, reduce_only: null, post_only: null, time_in_force: 'GTC', fee: null,
  ts_us: T0 as never, ts_precision: 'ms', updated_ts_us: null, ...o,
});
const fill = (id: string, o: Partial<MyTrade> = {}): MyTrade => ({
  exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', id, order_id: null, side: 'buy', price: 88000, amount: 0.01, cost: 880, fee: { currency: 'USDT', cost: 0.88, rate: null },
  taker_or_maker: 'taker', ts_us: T0 as never, ts_precision: 'ms', ...o,
});
const position = (symbol: string, o: Partial<Position> = {}): Position => ({
  exchange: 'binance', market: 'futures', symbol, side: 'long', contracts: 0.1, contract_size: 1, entry_price: 87000, mark_price: 88000, liquidation_price: null,
  notional: 8800, unrealized_pnl: 100, realized_pnl: null, leverage: 5, margin_mode: 'cross', collateral: null, ts_us: T0 as never, ts_precision: 'ms', ...o,
});

type Answers = Partial<Record<string, { spot?: unknown[]; futures?: unknown[] }>>;
function fakeBus(a: { orders?: Answers; trades?: Answers; positions?: Answers } = {}) {
  return vi.fn(async (name: string, input: Record<string, unknown>) => {
    const acc = input.account_id as string;
    const m = input.market as 'spot' | 'futures';
    if (name === 'account.orders') return { account_id: acc, orders: a.orders?.[acc]?.[m] ?? [] };
    if (name === 'account.myTrades') return { account_id: acc, trades: a.trades?.[acc]?.[m] ?? [] };
    if (name === 'account.positions') return { account_id: acc, positions: a.positions?.[acc]?.[m] ?? [] };
    if (name === 'orders.cancel') return { account_id: acc, order_id: input.order_id, order: null };
    if (name === 'conditional.cancel') return { id: input.id, status: 'canceled' };
    throw new Error(name);
  });
}

async function settle() {
  for (let i = 0; i < 4; i++) await tick();
  flush();
}

const cond = (o: Partial<ConditionalOrder> = {}): ConditionalOrder => ({
  id: 'c1', account_id: 'acc-7f3a', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 0.5, kind: 'stop_loss', when: 'below',
  trigger_price: 96.4, trail_percent: null, trail_amount: null, peak_price: null, order_type: 'market', limit_price: null, reduce_only: false,
  oco_group: null, status: 'active', order_id: null, message: null, created_ts_us: 0, updated_ts_us: 0, fired_ts_us: null, ...o,
});

function setup(o: { config?: Record<string, unknown>; query?: ReturnType<typeof fakeBus>; accounts?: ExchangeAccount[]; signedIn?: boolean; conditionals?: ConditionalOrder[] } = {}) {
  const query = o.query ?? fakeBus();
  const portfolio = { owner: () => 'u1', accounts: () => o.accounts ?? [A1, A2], signedIn: () => o.signedIn ?? true };
  const f = fakeData();
  const { env, writes } = envFor('userTradingData', o.config ?? {}, f.data, { bus: { query, conditionals: () => o.conditionals ?? [] } as never, tz: 'utc', portfolio: portfolio as never });
  render(() => <TradingDataBody {...env} />);
  return { query, writes };
}

const calls = (q: ReturnType<typeof fakeBus>, name: string) => q.mock.calls.filter(([n]) => n === name).map(([, i]) => i);

describe('User Trading Data body', () => {
  it('asks to sign in, then for an account', () => {
    setup({ signedIn: false });
    expect(screen.getByText('Not signed in')).toBeTruthy();
    cleanup();
    setup({ accounts: [] });
    expect(screen.getByText('No exchange accounts')).toBeTruthy();
  });

  it('lists the fills of every account in the spot and derivatives wallets, newest first, with the account name', async () => {
    const query = fakeBus({
      trades: {
        'acc-7f3a': { spot: [fill('t1')], futures: [fill('t2', { market: 'futures', symbol: 'BTC/USDT:USDT', ts_us: (T0 + 1000) as never })] },
        'acc-9c1d': { spot: [fill('t3', { exchange: 'bybit', ts_us: (T0 - 1000) as never })] },
      },
    });
    setup({ query });
    await settle();
    expect(calls(query, 'account.myTrades')).toHaveLength(4);
    expect(calls(query, 'account.myTrades')[0]).toMatchObject({ limit: 100 });
    const rows = [...document.querySelectorAll('[data-pm-trade-row]')].map((e) => e.getAttribute('data-pm-trade-row'));
    expect(rows).toEqual(['t2', 't1', 't3']);
    expect(document.querySelector('[data-pm-trade-row="t2"]')!.textContent).toContain('binance • Paper Binance • derivatives');
    expect(document.querySelector('[data-pm-trade-row="t3"]')!.textContent).toContain('bybit • spot');
    expect(document.body.textContent).not.toContain('Unknown');
  });

  it('cancels an open order of an account that may trade, and reads the orders again', async () => {
    const query = fakeBus({
      orders: { 'acc-7f3a': { spot: [order('o1')] }, 'acc-9c1d': { spot: [order('o2', { exchange: 'bybit' })] } },
    });
    setup({ query, config: { activeTab: 'orders' } });
    await settle();
    expect(calls(query, 'account.orders')[0]).toMatchObject({ status: 'open' });
    expect(calls(query, 'account.orders')[0]).not.toHaveProperty('limit');
    // The read share cannot cancel.
    expect(screen.queryByLabelText('Cancel order o2')).toBeNull();
    fireEvent.click(screen.getByLabelText('Cancel order o1'));
    await settle();
    expect(calls(query, 'orders.cancel')).toEqual([{ account_id: 'acc-7f3a', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', order_id: 'o1' }]);
    expect(calls(query, 'account.orders').filter((i) => i.account_id === 'acc-7f3a')).toHaveLength(4);
  });

  it('lists the conditional orders the server keeps for the shown accounts, with a cancel', async () => {
    const query = fakeBus();
    const list = [
      cond(),
      cond({ id: 'c2', account_id: 'acc-9c1d', exchange: 'bybit', kind: 'trailing_stop', trigger_price: null, trail_percent: 2, peak_price: 90000, created_ts_us: 1 }),
      cond({ id: 'c3', account_id: 'acc-other' }),
      cond({ id: 'c4', kind: 'take_profit', when: 'above', trigger_price: 1.00001, created_ts_us: -1, sign_in_until_ts_us: 0 }),
      cond({ id: 'c5', created_ts_us: -2, sign_in_until_ts_us: 4_000_000_000_000_000, without_sign_in_until_ts_us: 4_000_000_000_000_000 }),
    ];
    setup({ query, config: { activeTab: 'orders' }, conditionals: list });
    await settle();
    const row = (id: string) => document.querySelector(`[data-pm-conditional-row="${id}"]`);
    expect(row('c1')!.textContent).toContain('STOP LOSS');
    expect(row('c1')!.textContent).toContain('≤ 96.4');
    expect(row('c1')!.textContent).toContain('WATCHING');
    const kept = (id: string) => row(id)!.querySelector('[title^="Kept by the server"]')!.getAttribute('title');
    expect(kept('c1')).toBe('Kept by the server: the exchange sees the order only when it fires');
    expect(kept('c4')).toContain('It needs your sign-in');
    expect(kept('c5')).toMatch(/when it fires\. It fires until Oct 2, 2096 at \d\d:\d\d even if you are signed out\.$/);
    expect(row('c2')!.textContent).toContain('2% trail');
    expect(row('c3')).toBeNull();
    // A price keeps every digit the server holds.
    expect(row('c4')!.textContent).toContain('≥ 1.00001');
    // Newest first; the read share cannot cancel.
    expect([...document.querySelectorAll('[data-pm-conditional-row]')].map((e) => e.getAttribute('data-pm-conditional-row'))).toEqual(['c2', 'c1', 'c4', 'c5']);
    expect(screen.queryByLabelText('Cancel conditional order c2')).toBeNull();
    fireEvent.click(screen.getByLabelText('Cancel conditional order c1'));
    await settle();
    expect(calls(query, 'conditional.cancel')).toEqual([{ id: 'c1' }]);
  });

  it('shows the level an exchange trigger order waits for', async () => {
    const query = fakeBus({ orders: { 'acc-7f3a': { spot: [order('o9', { type: 'market', price: null, trigger_price: 91234.5 })] } } });
    setup({ query, config: { activeTab: 'orders' } });
    await settle();
    expect(document.querySelector('[data-pm-order-row="o9"]')!.textContent).toContain('trigger 91,234.5');
  });

  it('asks for recent closed orders too when the settings say so', async () => {
    const query = fakeBus({ orders: { 'acc-7f3a': { spot: [order('o1', { status: 'closed', filled: 0.01 })] } } });
    setup({ query, config: { activeTab: 'orders', showClosedOrders: true, accountId: 'acc-7f3a' } });
    await settle();
    expect(calls(query, 'account.orders')).toEqual([
      expect.objectContaining({ account_id: 'acc-7f3a', market: 'spot', status: 'all', limit: 100 }),
      expect.objectContaining({ account_id: 'acc-7f3a', market: 'futures', status: 'all', limit: 100 }),
    ]);
    expect(document.querySelector('[data-pm-order-row="o1"]')!.textContent).toContain('CLOSED');
    expect(screen.queryByLabelText('Cancel order o1')).toBeNull();
  });

  it('lists the open positions of the derivatives wallets, largest first, with the PnL sign', async () => {
    const query = fakeBus({
      positions: { 'acc-7f3a': { futures: [position('ETH/USDT:USDT', { notional: 1200, unrealized_pnl: -12.5, side: 'short' }), position('BTC/USDT:USDT')] } },
    });
    setup({ query, config: { activeTab: 'positions' } });
    await settle();
    expect(calls(query, 'account.positions').map((i) => i.market)).toEqual(['futures', 'futures']);
    const rows = [...document.querySelectorAll('[data-pm-position-row]')];
    expect(rows.map((e) => e.getAttribute('data-pm-position-row'))).toEqual(['BTC/USDT:USDT', 'ETH/USDT:USDT']);
    expect(rows[0]!.textContent).toContain('+100');
    expect(rows[1]!.textContent).toContain('-12.5');
    expect(rows[1]!.textContent).toContain('SHORT');
  });

  it('saves the tab, the account and the limits in the config', async () => {
    const { writes } = setup();
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Orders' }));
    flush();
    expect(writes).toEqual([{ activeTab: 'orders' }]);
    cleanup();
    const f = fakeData();
    const portfolio = { owner: () => 'u1', accounts: () => [A1, A2], signedIn: () => true };
    const s = envFor('userTradingData', {}, f.data, { portfolio: portfolio as never });
    render(() => <TradingDataSettings {...s.env} />);
    flush();
    const accounts = screen.getByLabelText('Accounts') as HTMLSelectElement;
    expect([...accounts.options].map((o) => o.textContent)).toEqual(['All accounts', 'Paper Binance (binance)', 'bybit (bybit)']);
    accounts.selectedIndex = 1;
    fireEvent.change(accounts);
    fireEvent.click(screen.getByRole('switch', { name: 'Show closed orders' }));
    flush();
    expect(s.writes).toEqual([{ accountId: 'acc-7f3a' }, { showClosedOrders: true }]);
  });

  it('reads the config and the React settings', () => {
    expect(readTradingDataConfig(undefined)).toEqual({ activeTab: 'trades', accountId: 'all', showClosedOrders: false, tradesLimit: 100 });
    expect(readTradingDataConfig({ activeTab: 'x', accountId: '', tradesLimit: 5, showClosedOrders: 'yes' })).toEqual({ activeTab: 'trades', accountId: 'all', showClosedOrders: false, tradesLimit: 100 });
    expect(legacyTradingDataConfig({ activeTab: 'positions', selectedAccountId: 'all', showZeroPositions: true, tradesLimit: 3 })).toEqual({ activeTab: 'positions', accountId: 'all', tradesLimit: 10 });
    expect(legacyTradingDataConfig(null)).toEqual({});
  });
});
