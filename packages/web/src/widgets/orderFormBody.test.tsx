import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createMemo, createSignal, flush } from 'solid-js';
import type { MarketInfo } from '@profitmaker/types/contract';
import OrderForm from './orderform/OrderForm';
import OrderFormSettings from './orderform/OrderFormSettings';
import { envFor, fakeData, tick } from './testing';
import { ApiError } from '../server/http';
import { orUnknownOutcome } from '../server/unknownOutcome';
import { createPicks, type Picks } from '../state/picks';

afterEach(cleanup);

const SPOT: MarketInfo = {
  exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT', settle: null, active: true, contract: false, linear: null,
  contract_size: null, expiry_ts_us: null, price_step: 0.01, amount_step: 0.00001, min_amount: 0.00001, max_amount: 9000, min_cost: 5, min_price: null, max_price: null,
};
const SWAP: MarketInfo = { ...SPOT, market: 'futures', symbol: 'BTC/USDT:USDT', settle: 'USDT', contract: true, linear: true, contract_size: 0.001, amount_step: 1, min_amount: 1, min_cost: null };
const MARGIN: MarketInfo = { ...SPOT, market: 'margin', margin_modes: ['cross'], margin_loans: ['none', 'borrow', 'repay'] };

const DAY_US = 86_400_000_000;

function setup(opts: { account?: string | null; config?: Record<string, unknown>; info?: MarketInfo | Error; status?: string; filled?: number; futures?: boolean; margin?: boolean; exchange?: string; place?: () => Promise<unknown>; conditionalError?: string; picks?: Picks; signInUntilUs?: number; longestDays?: number; grant?: () => number; source?: string; attended?: boolean; sandbox?: boolean; accounts?: 'loading'; byTime?: boolean } = {}) {
  const f = fakeData();
  let info = opts.info ?? (opts.futures ? SWAP : opts.margin ? MARGIN : SPOT);
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'market.info') {
      if (info instanceof Error) throw info;
      return info;
    }
    if (name === 'orders.place') {
      if (opts.place) return opts.place();
      const status = opts.status ?? 'closed';
      return { id: 'n1', status, filled: opts.filled ?? (status === 'closed' ? input.amount : 0), average: 100, ...input };
    }
    if (name === 'conditional.create') {
      if (opts.conditionalError) throw new Error(opts.conditionalError);
      const own = input.without_sign_in_us && opts.grant ? opts.grant() : null;
      return { id: `c${query.mock.calls.length}`, status: 'active', sign_in_until_ts_us: own ?? opts.signInUntilUs ?? null, without_sign_in_until_ts_us: own, ...input };
    }
    throw new Error(name);
  });
  const group = {
    id: 'g-red',
    color: '#ef4444',
    account: opts.account === undefined ? 'a1' : opts.account,
    ...(opts.exchange ? { exchange: opts.exchange } : {}),
    ...(opts.futures ? { market: 'futures', trading_pair: 'BTC/USDT:USDT' } : opts.margin ? { market: 'margin' } : {}),
  };
  const { env, writes } = envFor('orderForm', opts.config ?? {}, f.data, { bus: { query, conditionals: () => [], accounts: () => (opts.accounts ? [] : [{ id: 'a1', source: opts.source, attended: opts.attended, ...(opts.sandbox ? { sandbox: true } : {}) }]), accountsUnavailable: () => (opts.accounts ? null : []) } as never, group, ...(opts.picks ? { picks: opts.picks } : {}) });
  if (opts.signInUntilUs) env.system = { ...env.system, runtime: () => ({ features: { conditional_needs_sign_in: true }, ...(opts.longestDays === undefined ? {} : { limits: { conditional_without_sign_in_us: opts.longestDays * DAY_US } }) }) as never };
  if (opts.byTime) env.system = { ...env.system, runtime: () => ({ features: { conditional_steps: true } }) as never };
  render(() => <OrderForm {...env} />);
  f.setTicker({ last: 100 });
  f.setBalances([
    { currency: 'USDT', free: 1000 },
    { currency: 'BTC', free: 0.5 },
  ]);
  return { f, query, writes, setInfo: (i: MarketInfo | Error) => void (info = i) };
}

const field = (name: string) => document.querySelector(`[data-pm-order-field="${name}"]`) as HTMLInputElement;
const side = (s: 'buy' | 'sell') => document.querySelector(`[data-pm-order-side="${s}"]`) as HTMLButtonElement;
const type = (value: string, name = 'amount') => {
  fireEvent.input(field(name), { target: { value } });
  flush();
};
const placed = (q: ReturnType<typeof vi.fn>) => q.mock.calls.filter(([n]) => n === 'orders.place').map(([, i]) => i as Record<string, unknown>);
async function ready() {
  await tick();
  flush();
}

describe('Place Order body', () => {
  it('takes a price picked in the Order Book of its group, as a limit order on the tick', async () => {
    const picks = createPicks();
    setup({ picks, config: { defaultOrderType: 'market' } });
    for (let i = 0; i < 3; i++) await tick();
    flush();
    const btc = '["binance","spot","BTC/USDT"]';
    picks.pick('g-red', { price: 88390.804, side: 'ask', instrument: btc });
    flush();
    expect(field('price').value).toBe('88390.8');
    picks.pick('g-red', { price: 2000, side: 'ask', instrument: '["binance","spot","ETH/USDT"]' });
    flush();
    expect(field('price').value).toBe('88390.8');
    picks.pick('other-group', { price: 1, side: 'bid', instrument: btc });
    flush();
    expect(field('price').value).toBe('88390.8');
  });

  it('says what the group lacks and reads nothing without an account', async () => {
    const { query } = setup({ account: null });
    await ready();
    expect(screen.getByText('No Trading Instrument Selected')).toBeTruthy();
    expect(screen.getByText('Current selection: account: Not set, exchange: binance, market: spot, pair: BTC/USDT')).toBeTruthy();
    expect(query).not.toHaveBeenCalled();
  });

  it('opens without errors and shows them all on Buy (parity fix 3)', async () => {
    const { query } = setup();
    await ready();
    expect(query).toHaveBeenCalledWith('market.info', { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' });
    expect(document.body.textContent).not.toContain('Enter an amount');
    expect(document.querySelector('[data-pm-last-price]')!.textContent).toBe('100.00 USDT');
    fireEvent.click(side('buy'));
    flush();
    expect(screen.getByText('Enter an amount')).toBeTruthy();
    expect(placed(query)).toEqual([]);
  });

  it('shows a field error once the field was edited and left', async () => {
    setup();
    await ready();
    type('0.000001');
    expect(document.body.textContent).not.toContain('Less than one lot');
    fireEvent.blur(field('amount'));
    flush();
    expect(screen.getByText('Less than one lot (0.00001 BTC)')).toBeTruthy();
    type('0.1');
    expect(document.body.textContent).not.toContain('Less than one lot');
  });

  it('sends a market buy on the lot grid with an idempotency key, then clears the amount', async () => {
    const { f, query } = setup();
    await ready();
    type('0.123456');
    expect(document.querySelector('[data-pm-order-estimate]')!.textContent).toContain('12.35 USDT');
    fireEvent.click(side('buy'));
    await ready();
    const [order] = placed(query);
    expect(order).toEqual({ account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.12345, client_order_id: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(f.refreshed).toContain('a1');
    expect(document.querySelector('[data-pm-order-outcome="ok"]')!.textContent).toContain('Order filled');
    expect(field('amount').value).toBe('');
    // A second submit gets its own key.
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(query)[1]!.client_order_id).not.toBe(order!.client_order_id);
  });

  it('rounds a limit sell price up, sends post only, and never reduce only on spot', async () => {
    const { query } = setup({ config: { reduceOnly: true }, status: 'open' });
    await ready();
    fireEvent.click(screen.getByRole('radio', { name: 'Limit' }));
    flush();
    type('100.019', 'price');
    type('0.1');
    fireEvent.click(screen.getByLabelText('Post only'));
    flush();
    fireEvent.click(side('sell'));
    await ready();
    expect(placed(query)[0]).toMatchObject({ side: 'sell', type: 'limit', amount: 0.1, price: 100.02, post_only: true });
    expect(placed(query)[0]).not.toHaveProperty('reduce_only');
    expect(document.querySelector('[data-pm-order-outcome="ok"]')!.textContent).toContain('Order placed');
  });

  it('sends the time in force of a limit order, never with post only', async () => {
    const { query } = setup({ config: { timeInForce: 'IOC' }, status: 'canceled' });
    await ready();
    fireEvent.click(screen.getByRole('radio', { name: 'Limit' }));
    flush();
    const tifSelect = screen.getByLabelText('Time in force') as HTMLSelectElement;
    expect(tifSelect.value).toBe('IOC');
    type('100', 'price');
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(query)[0]).toMatchObject({ type: 'limit', time_in_force: 'IOC' });
    expect(document.querySelector('[data-pm-order-outcome="failed"]')!.textContent).toContain('nothing could be filled at once');
    // Post only rests on the book: the select shows GTC and nothing else is sent.
    fireEvent.click(screen.getByLabelText('Post only'));
    flush();
    expect(tifSelect.disabled).toBe(true);
    expect(tifSelect.value).toBe('GTC');
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(query)[1]).toMatchObject({ post_only: true });
    expect(placed(query)[1]).not.toHaveProperty('time_in_force');
  });

  it('does not call an order failed when the server never answered, and reads the account again (#348)', async () => {
    const lost = orUnknownOutcome('orders.place', new ApiError('TIMEOUT', 'the server did not answer in time', 0, true));
    const { f } = setup({ place: () => Promise.reject(lost) });
    await ready();
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    const shown = document.querySelector('[data-pm-order-outcome="failed"]')!.textContent;
    expect(shown).toContain('Order not confirmed');
    expect(shown).toContain('check the open orders and positions before you place it again');
    expect(f.refreshed).toContain('a1');
    // The entry stays for a second try after the check.
    expect(field('amount').value).toBe('0.1');
  });

  it('does not explain a rejected IOC order as missing liquidity', async () => {
    setup({ config: { timeInForce: 'IOC', defaultType: 'limit' }, status: 'rejected' });
    await ready();
    type('100', 'price');
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    const text = document.querySelector('[data-pm-order-outcome="failed"]')!.textContent;
    expect(text).toContain('the exchange answered rejected');
    expect(text).not.toContain('filled at once');
  });

  it('turns post only off when an order must fill at once', async () => {
    setup({ config: { postOnly: true, defaultType: 'limit' } });
    await ready();
    const tifSelect = screen.getByLabelText('Time in force') as HTMLSelectElement;
    expect(tifSelect.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Post only'));
    flush();
    tifSelect.selectedIndex = 2;
    fireEvent.change(tifSelect);
    flush();
    expect(tifSelect.value).toBe('FOK');
    expect(screen.getByRole('switch', { name: 'Post only' }).getAttribute('aria-checked')).toBe('false');
  });

  it('puts the largest buy or the holdings into the amount with a click', async () => {
    setup();
    await ready();
    // 1000 USDT at 100 with the 0.1% fee: 9.99 BTC on the lot grid.
    const [holdings, maxBuy] = screen.getAllByTitle('Use as the amount');
    expect(maxBuy!.textContent).toBe('9.99 BTC');
    fireEvent.click(maxBuy!);
    flush();
    expect(field('amount').value).toBe('9.99');
    fireEvent.click(holdings!);
    flush();
    expect(field('amount').value).toBe('0.5');
  });

  it('blocks a sell the holdings cannot cover and keeps the buy side open', async () => {
    const { query } = setup();
    await ready();
    type('1');
    fireEvent.click(side('sell'));
    await ready();
    expect(screen.getByText('Not enough BTC: the sell needs 1, 0.5 available')).toBeTruthy();
    expect(placed(query)).toEqual([]);
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(query)[0]).toMatchObject({ side: 'buy', amount: 1 });
  });

  it('does not block a derivatives sell by spot holdings and sends reduce only when set', async () => {
    const { query } = setup({ futures: true, config: { reduceOnly: true } });
    await ready();
    expect(document.body.textContent).not.toContain('Holdings');
    type('3');
    fireEvent.click(side('sell'));
    await ready();
    expect(placed(query)[0]).toMatchObject({ market: 'futures', symbol: 'BTC/USDT:USDT', side: 'sell', amount: 3, reduce_only: true });
  });

  it('asks once more when confirmation is on, and an edit withdraws the question', async () => {
    const { query } = setup({ config: { confirm: true } });
    await ready();
    type('0.1');
    fireEvent.click(side('buy'));
    flush();
    expect(document.querySelector('[data-pm-order-confirm]')!.textContent).toContain('Buy 0.1 BTC at market?');
    expect(placed(query)).toEqual([]);
    type('0.2');
    expect(document.querySelector('[data-pm-order-confirm]')).toBeNull();
    fireEvent.click(side('buy'));
    flush();
    fireEvent.click(screen.getByText('Confirm'));
    await ready();
    expect(placed(query)).toEqual([expect.objectContaining({ side: 'buy', amount: 0.2 })]);
  });

  it('reports an order the exchange did not take and keeps the entry', async () => {
    setup({ status: 'rejected' });
    await ready();
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    expect(document.querySelector('[data-pm-order-outcome="failed"]')!.textContent).toContain('the exchange answered rejected');
    expect(field('amount').value).toBe('0.1');
  });

  it('reports the part that traded when the rest was canceled', async () => {
    setup({ status: 'canceled', filled: 0.04 });
    await ready();
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    expect(document.querySelector('[data-pm-order-outcome="ok"]')!.textContent).toContain('Order partly filled');
    expect(document.querySelector('[data-pm-order-outcome="ok"]')!.textContent).toContain('0.04 of 0.1 filled, the rest canceled');
  });

  it('keeps an entry typed while an order is in flight', async () => {
    let done: (v: unknown) => void = () => {};
    setup({ place: () => new Promise((r) => (done = r)) });
    await ready();
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    type('0.3');
    done({ id: 'n1', status: 'closed', filled: 0.1, amount: 0.1 });
    await ready();
    expect(document.querySelector('[data-pm-order-outcome="ok"]')).toBeTruthy();
    expect(field('amount').value).toBe('0.3');
  });

  it('withdraws a confirmation when a switch or the account changes', async () => {
    const f = fakeData();
    const query = vi.fn(async (name: string) => (name === 'market.info' ? SPOT : { id: 'n1', status: 'open', filled: 0, amount: 0.1 }));
    const { env } = envFor('orderForm', { confirm: true, defaultType: 'limit' }, f.data, { bus: { query, conditionals: () => [], accounts: () => [], accountsUnavailable: () => [] } as never, group: { account: 'a1' } });
    const [account, setAccount] = createSignal('a1');
    render(() => <OrderForm {...env} group={() => ({ ...env.group()!, account: account() })} />);
    f.setTicker({ last: 100 });
    await ready();
    type('99', 'price');
    type('0.1');
    fireEvent.click(side('buy'));
    flush();
    expect(document.querySelector('[data-pm-order-confirm]')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Post only'));
    flush();
    expect(document.querySelector('[data-pm-order-confirm]')).toBeNull();
    fireEvent.click(side('buy'));
    flush();
    expect(document.querySelector('[data-pm-order-confirm]')).toBeTruthy();
    setAccount('a2');
    flush();
    expect(document.querySelector('[data-pm-order-confirm]')).toBeNull();
    expect(placed(query)).toEqual([]);
  });

  it('keeps Buy and Sell off while the trading rules fail, and retries', async () => {
    const { query, setInfo } = setup({ info: new Error('boom') });
    await ready();
    expect(screen.getByText(/Trading rules did not load: boom/)).toBeTruthy();
    expect(side('buy').disabled).toBe(true);
    setInfo(SPOT);
    fireEvent.click(screen.getByText('Retry'));
    await ready();
    expect(query.mock.calls.filter(([n]) => n === 'market.info')).toHaveLength(2);
    expect(side('buy').disabled).toBe(false);
  });

  it('clears the entry and says so when the group moves to another instrument', async () => {
    const f = fakeData();
    const query = vi.fn(async (name: string, input: Record<string, unknown>) => (name === 'market.info' ? { ...SPOT, symbol: input.symbol, base: String(input.symbol).split('/')[0] } : null));
    const { env } = envFor('orderForm', {}, f.data, { bus: { query, conditionals: () => [], accounts: () => [], accountsUnavailable: () => [] } as never, group: { account: 'a1' } });
    const [pair, setPair] = createSignal('BTC/USDT');
    render(() => {
      const instrument = createMemo(() => ({ exchange: 'binance', market: 'spot' as never, symbol: pair() }));
      return <OrderForm {...env} group={() => ({ ...env.group()!, trading_pair: pair() })} instrument={instrument} />;
    });
    await ready();
    type('0.5');
    setPair('ETH/USDT');
    await ready();
    expect(screen.getByText('Instrument changed from BTC/USDT to ETH/USDT. Amount and price were cleared.')).toBeTruthy();
    expect(field('amount').value).toBe('');
    expect(side('buy').textContent).toBe('Buy ETH');
  });
});

describe('Place Order settings', () => {
  it('saves the defaults in the widget config', async () => {
    const f = fakeData();
    const { env, writes } = envFor('orderForm', {}, f.data);
    render(() => <OrderFormSettings {...env} />);
    flush();
    const select = screen.getByLabelText('Order type the form opens on') as HTMLSelectElement;
    select.selectedIndex = 1;
    fireEvent.change(select);
    fireEvent.click(screen.getByRole('switch', { name: 'Confirm before sending' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Post only' }));
    flush();
    const tifDefault = screen.getByLabelText('Time in force of limit orders') as HTMLSelectElement;
    tifDefault.selectedIndex = 1;
    fireEvent.change(tifDefault);
    flush();
    expect(writes).toEqual([{ defaultType: 'limit' }, { confirm: true }, { postOnly: true }, { timeInForce: 'IOC' }]);
  });
});

describe('stop orders and take profit / stop loss (kept by the server)', () => {
  it('keeps a stop on the server: a buy above the price fires when the price rises to it', async () => {
    const { query } = setup();
    await tick();
    fireEvent.click(screen.getByText('Stop'));
    flush();
    expect(screen.getByText('Stop price')).toBeTruthy();
    fireEvent.input(field('price'), { target: { value: '105' } });
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    flush();
    fireEvent.click(document.querySelector('[data-pm-order-side="buy"]')!);
    await tick();
    flush();
    expect(query).toHaveBeenCalledWith('conditional.create', expect.objectContaining({ account_id: 'a1', symbol: 'BTC/USDT', side: 'buy', amount: 0.1, kind: 'trigger', when: 'above', trigger_price: 105, order_type: 'market' }));
    expect(query.mock.calls.some(([n]) => n === 'orders.place')).toBe(false);
    expect(document.querySelector('[data-pm-order-outcome]')!.textContent).toContain('Stop kept by the server');
  });

  it('a filled market buy gets its take profit and stop loss for what filled, in one OCO group', async () => {
    const { query } = setup();
    await tick();
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    const switches = document.querySelectorAll('[data-pm-order-protection] [role="switch"]');
    fireEvent.click(switches[0]!);
    fireEvent.click(switches[1]!);
    flush();
    fireEvent.input(screen.getByLabelText('Take profit percent'), { target: { value: '5' } });
    fireEvent.input(screen.getByLabelText('Stop loss percent'), { target: { value: '2' } });
    flush();
    expect(document.querySelector('[data-pm-order-level="Take profit"]')!.textContent).toContain('buy now → 105.00');
    fireEvent.click(document.querySelector('[data-pm-order-side="buy"]')!);
    await tick();
    await tick();
    flush();
    const created = query.mock.calls.filter(([n]) => n === 'conditional.create').map(([, i]) => i as Record<string, unknown>);
    expect(created).toHaveLength(2);
    expect(created[0]).toMatchObject({ side: 'sell', amount: 0.1, kind: 'take_profit', when: 'above', trigger_price: 105, reduce_only: false });
    expect(created[1]).toMatchObject({ side: 'sell', amount: 0.1, kind: 'stop_loss', when: 'below', trigger_price: 98 });
    expect(typeof created[0]!.oco_group === 'string' && (created[0]!.oco_group as string).length > 0).toBe(true);
    expect(created[0]!.oco_group).toBe(created[1]!.oco_group);
    expect(document.querySelector('[data-pm-order-outcome]')!.textContent).toContain('Take profit at 105.00 and stop loss at 98.00 kept by the server');
  });

  const signInUntilUs = Date.UTC(2026, 11, 23, 10, 5) * 1000;
  const own = Date.UTC(2027, 0, 22, 10, 5) * 1000;
  const term = () => screen.queryByRole('radiogroup', { name: 'Without sign-in' }) ?? document.querySelector('[data-pm-order-without-sign-in]');
  const send = async (side: 'buy' | 'sell' = 'buy') => {
    fireEvent.click(document.querySelector(`[data-pm-order-side="${side}"]`)!);
    for (let i = 0; i < 4; i++) await tick();
    flush();
    return document.querySelector('[data-pm-order-outcome]')!.textContent;
  };

  it('lets the owner choose how long a stop fires without the sign-in, and remembers it', async () => {
    const { query, writes } = setup({ signInUntilUs, longestDays: 90, config: { withoutSignInDays: 30 }, grant: () => own });
    await tick();
    fireEvent.click(screen.getByText('Stop'));
    flush();
    expect(Array.from(term()!.querySelectorAll('button'), (b) => b.textContent)).toEqual(['No', '1d', '7d', '30d', '90d']);
    expect(document.querySelector('[data-pm-order-sign-in-note]')!.textContent).toBe('For 30 days it fires even if you are signed out or our server has restarted. The permission ends with the order.');
    fireEvent.input(field('price'), { target: { value: '105' } });
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    flush();
    const said = await send();
    expect(query).toHaveBeenCalledWith('conditional.create', expect.objectContaining({ kind: 'trigger', without_sign_in_us: 30 * DAY_US }));
    expect(said).toMatch(/while the terminal is closed too, until Jan 2[123], 2027 at \d\d:\d\d, also after you sign out\./);
    fireEvent.click(screen.getByText('7d'));
    await tick();
    expect(writes.at(-1)).toMatchObject({ withoutSignInDays: 7 });
  });

  it('keeps the term within what the server allows, and asks nothing where it allows none', async () => {
    const { query } = setup({ signInUntilUs, longestDays: 0, config: { withoutSignInDays: 30 } });
    await tick();
    fireEvent.click(screen.getByText('Stop'));
    flush();
    expect(term()).toBeNull();
    expect(document.querySelector('[data-pm-order-sign-in-note]')!.textContent).toMatch(/^It needs your sign-in/);
    fireEvent.input(field('price'), { target: { value: '105' } });
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    flush();
    await send();
    expect(query.mock.calls.find(([n]) => n === 'conditional.create')![1]).not.toHaveProperty('without_sign_in_us');
  });

  it('protects the position on the sign-in alone when the permission is refused, and says so', async () => {
    const { query } = setup({
      signInUntilUs,
      longestDays: 90,
      config: { withoutSignInDays: 7 },
      grant: () => {
        throw new Error('The key service lets no order fire while its owner is signed out.');
      },
    });
    await tick();
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    const switches = document.querySelectorAll('[data-pm-order-protection] [role="switch"]');
    fireEvent.click(switches[0]!);
    fireEvent.click(switches[1]!);
    flush();
    fireEvent.input(screen.getByLabelText('Take profit percent'), { target: { value: '5' } });
    fireEvent.input(screen.getByLabelText('Stop loss percent'), { target: { value: '2' } });
    flush();
    const said = await send();
    const asked = query.mock.calls.filter(([n]) => n === 'conditional.create').map(([, i]) => [i.kind, i.without_sign_in_us]);
    expect(asked).toEqual([['take_profit', 7 * DAY_US], ['take_profit', undefined], ['stop_loss', undefined]]);
    expect(said).toMatch(/Take profit at 105.00 and stop loss at 98.00 kept by the server until your sign-in ends on Dec 2[234], 2026 at \d\d:\d\d\. Not after you sign out: The key service lets no order fire while its owner is signed out\./);
  });

  it('says that a stop needs the sign-in before it is set, and until when it is kept after', async () => {
    setup({ signInUntilUs: Date.UTC(2026, 11, 23, 10, 5) * 1000 });
    await tick();
    expect(document.querySelector('[data-pm-order-sign-in-note]')).toBeNull();
    fireEvent.click(screen.getByText('Stop'));
    flush();
    expect(document.querySelector('[data-pm-order-sign-in-note]')!.textContent).toBe('It needs your sign-in. If that has ended, or our server has restarted since you last opened the terminal, the order fails when the price is reached.');
    fireEvent.input(field('price'), { target: { value: '105' } });
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    flush();
    fireEvent.click(document.querySelector('[data-pm-order-side="buy"]')!);
    await tick();
    flush();
    expect(document.querySelector('[data-pm-order-outcome]')!.textContent).toContain('It fires while the terminal is closed too, until your sign-in ends on Dec 23, 2026 at 10:05.');
  });

  it('says the same of a take profit kept by the server, and nothing where no sign-in is needed', async () => {
    setup({ signInUntilUs: Date.UTC(2026, 11, 23, 10, 5) * 1000 });
    await tick();
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    fireEvent.click(document.querySelectorAll('[data-pm-order-protection] [role="switch"]')[0]!);
    flush();
    expect(document.querySelector('[data-pm-order-sign-in-note]')).toBeTruthy();
    fireEvent.input(screen.getByLabelText('Take profit percent'), { target: { value: '5' } });
    flush();
    fireEvent.click(document.querySelector('[data-pm-order-side="buy"]')!);
    await tick();
    await tick();
    flush();
    expect(document.querySelector('[data-pm-order-outcome]')!.textContent).toContain('Take profit at 105.00 kept by the server until your sign-in ends on Dec 23, 2026 at 10:05');
    cleanup();
    setup();
    await tick();
    fireEvent.click(screen.getByText('Stop'));
    flush();
    expect(document.querySelector('[data-pm-order-sign-in-note]')).toBeNull();
    cleanup();
    // The server holds the keys of its own accounts, so it needs no one's sign-in for them.
    setup({ signInUntilUs: 1, source: 'db' });
    await tick();
    fireEvent.click(screen.getByText('Stop'));
    flush();
    expect(document.querySelector('[data-pm-order-sign-in-note]')).toBeNull();
  });

  it('refuses a take profit on the losing side before anything is sent', async () => {
    const { query } = setup();
    await tick();
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    fireEvent.click(document.querySelectorAll('[data-pm-order-protection] [role="switch"]')[0]!);
    flush();
    fireEvent.click(screen.getByTitle('Switch between a percent from the entry and a price'));
    flush();
    fireEvent.input(screen.getByLabelText('Take profit price'), { target: { value: '90' } });
    flush();
    fireEvent.click(document.querySelector('[data-pm-order-side="buy"]')!);
    await tick();
    flush();
    expect(query.mock.calls.some(([n]) => n === 'orders.place')).toBe(false);
    expect(document.querySelector('[data-pm-order-outcome]')!.textContent).toContain('The take profit must be above the entry');
  });
});

describe('stops and protection kept by the exchange (contract 1.9.0)', () => {
  const NATIVE = { ...SPOT, trigger_orders: true, attached_tp_sl: true };

  it('sends a stop to the exchange as a trigger order when it is chosen and the exchange can', async () => {
    const { query, writes } = setup({ info: NATIVE, config: { keepOn: 'exchange' } });
    await tick();
    fireEvent.click(screen.getByText('Stop'));
    flush();
    expect(document.querySelector('[data-pm-order-keeper="exchange"]')).toBeTruthy();
    fireEvent.input(field('price'), { target: { value: '95' } });
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    flush();
    fireEvent.click(document.querySelector('[data-pm-order-side="sell"]')!);
    await tick();
    flush();
    expect(placed(query)).toEqual([expect.objectContaining({ side: 'sell', type: 'market', amount: 0.1, trigger_price: 95, trigger_when: 'below' })]);
    expect(query.mock.calls.some(([n]) => n === 'conditional.create')).toBe(false);
    // Server again: the choice is saved in the widget config.
    fireEvent.click(screen.getByText('Server'));
    flush();
    expect(writes.at(-1)).toMatchObject({ keepOn: 'server' });
  });

  it('attaches the take profit and stop loss to the entry; a trailing stop stays with the server', async () => {
    const { query } = setup({ info: NATIVE, config: { keepOn: 'exchange' } });
    await tick();
    fireEvent.input(field('amount'), { target: { value: '0.1' } });
    const switches = document.querySelectorAll('[data-pm-order-protection] [role="switch"]');
    fireEvent.click(switches[0]!);
    fireEvent.click(switches[1]!);
    flush();
    fireEvent.input(screen.getByLabelText('Take profit percent'), { target: { value: '5' } });
    fireEvent.input(screen.getByLabelText('Stop loss percent'), { target: { value: '2' } });
    flush();
    fireEvent.click(document.querySelector('[data-pm-order-side="buy"]')!);
    await tick();
    await tick();
    flush();
    expect(placed(query)).toEqual([expect.objectContaining({ side: 'buy', type: 'market', amount: 0.1, take_profit: { trigger_price: 105 }, stop_loss: { trigger_price: 98 } })]);
    expect(query.mock.calls.some(([n]) => n === 'conditional.create')).toBe(false);
    expect(document.querySelector('[data-pm-order-outcome]')!.textContent).toContain('kept by the exchange');
  });

  describe('a stop loss by time (contract 1.25.0)', () => {
    const byTime = () => screen.queryByRole('button', { name: 'Stop loss by time' });
    const send = async () => {
      fireEvent.click(side('buy'));
      for (let i = 0; i < 4; i++) await tick();
      flush();
      return document.querySelector('[data-pm-order-outcome]')!.textContent;
    };
    const open = async (opts: Parameters<typeof setup>[0]) => {
      const s = setup(opts);
      await tick();
      type('0.1');
      fireEvent.click(document.querySelectorAll('[data-pm-order-protection] [role="switch"]')[1]!);
      flush();
      return s;
    };

    it('is offered only by a server that keeps one', async () => {
      await open({});
      expect(byTime()).toBeNull();
    });

    it('sends the steps with the entry the order filled at, and remembers them', async () => {
      const { query, writes } = await open({ byTime: true });
      fireEvent.click(byTime()!);
      flush();
      expect(screen.queryByLabelText('Stop loss percent')).toBeNull();
      fireEvent.input(screen.getByLabelText('Stop loss step 2 percent'), { target: { value: '3' } });
      flush();
      fireEvent.click(screen.getByRole('button', { name: 'Remove step 3 of the stop loss' }));
      flush();
      expect(document.querySelector('[data-pm-order-level="Stop loss"]')!.textContent).toContain('buy now → 90.00, later 97.00');
      const said = await send();
      const steps = [{ after_us: 0, percent: 10 }, { after_us: 30_000_000, percent: 3 }];
      expect(query.mock.calls.filter(([n]) => n === 'conditional.create').map(([, i]) => i)).toEqual([expect.objectContaining({ side: 'sell', amount: 0.1, kind: 'stop_loss', entry_price: 100, steps })]);
      expect(said).toContain('Stop loss by time (10%, 3% after 30s) kept by the server');
      expect(writes.at(-1)).toMatchObject({ slSteps: steps });
    });

    it('stays with the server where the exchange could keep a fixed one', async () => {
      const { query } = await open({ byTime: true, info: NATIVE, config: { keepOn: 'exchange' } });
      fireEvent.click(byTime()!);
      flush();
      expect(document.querySelector('[data-pm-order-protection]')!.textContent).toContain('A distance that changes with time is kept by the server.');
      await send();
      expect(placed(query)[0]).not.toHaveProperty('stop_loss');
      expect(query.mock.calls.some(([n]) => n === 'conditional.create')).toBe(true);
    });

    it('sends nothing with steps that make no sense', async () => {
      const { query } = await open({ byTime: true });
      fireEvent.click(byTime()!);
      flush();
      fireEvent.input(screen.getByLabelText('Stop loss step 2 until'), { target: { value: '10s' } });
      flush();
      expect(await send()).toContain('Stop loss: each step must last longer than the one before it');
      expect(placed(query)).toEqual([]);
    });
  });

  describe('for an account whose keys its owner confirms (contract 1.21.0)', () => {
    const note = (what: 'stop-note' | 'protection') => document.querySelector(`[data-pm-order-${what}]`)!.textContent;
    const outcome = () => document.querySelector('[data-pm-order-outcome]')?.textContent;
    const protect = (percent: 'Take profit' | 'Stop loss') => {
      const at = percent === 'Take profit' ? 0 : 1;
      fireEvent.click(document.querySelectorAll('[data-pm-order-protection] [role="switch"]')[at]!);
      flush();
      fireEvent.input(screen.getByLabelText(`${percent} percent`), { target: { value: '2' } });
      flush();
    };
    const buy = async () => {
      fireEvent.click(side('buy'));
      await tick();
      await tick();
      flush();
    };

    it('gives the stop to the exchange, without a choice', async () => {
      const { query } = setup({ info: NATIVE, attended: true, config: { keepOn: 'server' } });
      await tick();
      fireEvent.click(screen.getByText('Stop'));
      flush();
      expect(document.querySelector('[data-pm-order-keeper]')).toBeNull();
      expect(note('stop-note')).toContain('The exchange keeps the stop');
      type('105', 'price');
      type('0.1');
      await buy();
      expect(placed(query)).toEqual([expect.objectContaining({ trigger_price: 105, trigger_when: 'above' })]);
      expect(query.mock.calls.some(([n]) => n === 'conditional.create')).toBe(false);
    });

    it('sends nothing when nobody can keep the stop or the protection, and says what to do', async () => {
      const { query } = setup({ attended: true });
      await tick();
      type('0.1');
      protect('Take profit');
      expect(note('protection')).toContain('need your confirmation');
      await buy();
      expect(outcome()).toContain('Not sent');
      expect(outcome()).toContain('send the order without them');
      fireEvent.click(screen.getByText('Stop'));
      flush();
      expect(note('stop-note')).toContain('Use another account for the stop');
      type('105', 'price');
      await buy();
      expect(outcome()).toContain('Not sent');
      expect(query.mock.calls.filter(([n]) => n !== 'market.info')).toEqual([]);
    });

    it('takes a fixed stop loss, not a trailing one', async () => {
      const { query } = setup({ info: NATIVE, attended: true });
      await tick();
      type('0.1');
      protect('Stop loss');
      fireEvent.click(screen.getByText('Trailing'));
      flush();
      fireEvent.input(screen.getByLabelText('Trailing stop percent'), { target: { value: '2' } });
      flush();
      expect(note('protection')).toContain('Choose a fixed stop loss');
      await buy();
      expect(placed(query)).toEqual([]);
      fireEvent.click(screen.getByText('Fixed'));
      flush();
      fireEvent.input(screen.getByLabelText('Stop loss percent'), { target: { value: '2' } });
      flush();
      await buy();
      expect(placed(query)).toEqual([expect.objectContaining({ stop_loss: { trigger_price: 98 } })]);
    });

    it('waits for the list of accounts before an entry with protection; a plain order does not', async () => {
      const { query } = setup({ accounts: 'loading' });
      await tick();
      type('0.1');
      protect('Take profit');
      await buy();
      expect(outcome()).toContain('have not loaded');
      expect(placed(query)).toEqual([]);
      fireEvent.click(document.querySelectorAll('[data-pm-order-protection] [role="switch"]')[0]!);
      flush();
      await buy();
      expect(placed(query)).toHaveLength(1);
    });
  });

  it('shows no choice where the exchange keeps none', async () => {
    setup({ config: { keepOn: 'exchange' } });
    await tick();
    fireEvent.click(screen.getByText('Stop'));
    flush();
    expect(document.querySelector('[data-pm-order-keeper]')).toBeNull();
    expect(document.querySelector('[data-pm-order-stop-note]')!.textContent).toContain('The server keeps a stop');
  });

  it('shows a Sandbox mark only when the selected account trades on the sandbox (#505)', async () => {
    setup();
    await ready();
    expect(document.querySelector('[data-pm-sandbox]')).toBeNull();
    expect(document.body.textContent).not.toContain('Sandbox');
    cleanup();

    setup({ sandbox: true });
    await ready();
    expect(document.querySelector('[data-pm-sandbox]')?.textContent).toBe('Sandbox');
  });

  describe('isolated margin orders (#497)', () => {
    const MARGIN_INFO: MarketInfo = {
      ...SPOT,
      market: 'margin',
      margin_modes: ['cross', 'isolated'],
      margin_loans: ['none', 'borrow', 'repay'],
      trigger_orders: false,
      attached_tp_sl: false,
    };

    function mountMargin(info: MarketInfo = MARGIN_INFO, config: Record<string, unknown> = {}) {
      const f = fakeData();
      const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (name === 'market.info') return info;
        if (name === 'orders.place') return { id: 'm1', status: 'closed', filled: input.amount, average: 100, ...input };
        throw new Error(name);
      });
      const { env } = envFor('orderForm', config, f.data, {
        bus: { query, conditionals: () => [], accounts: () => [{ id: 'a1' }], accountsUnavailable: () => [] } as never,
        group: { id: 'g-m', color: '#ef4444', account: 'a1', exchange: 'binance', market: 'margin', trading_pair: 'BTC/USDT' },
      });
      f.setTicker({ last: 100 });
      f.setBalancesByKey((k) => {
        if (k.wallet === 'cross') {
          return {
            account_id: 'a1',
            exchange: 'binance',
            wallet: 'cross',
            ts_us: 1 as never,
            ts_precision: 'ms',
            balances: [
              { currency: 'USDT', free: 100_000, used: 0, total: 100_000 },
              { currency: 'BTC', free: 10, used: 0, total: 10 },
            ],
          };
        }
        if (k.wallet === 'isolated' && k.symbol === 'BTC/USDT') {
          return {
            account_id: 'a1',
            exchange: 'binance',
            wallet: 'isolated',
            symbol: 'BTC/USDT',
            ts_us: 1 as never,
            ts_precision: 'ms',
            balances: [
              { currency: 'USDT', free: 50, used: 0, total: 50, borrowed: 0, interest: 0 },
              { currency: 'BTC', free: 0.2, used: 0.05, total: 0.25, borrowed: 0.1, interest: 0.002 },
            ],
          };
        }
        return null;
      });
      render(() => <OrderForm {...env} />);
      return { f, query };
    }

    it('uses the chosen isolated pair balance instead of cross margin, blocks overspending without borrow, and resets loan to none after placing', async () => {
      const { f, query } = mountMargin();
      await ready();

      // Switch to Isolated margin mode.
      fireEvent.click(screen.getByRole('radio', { name: 'Isolated' }));
      flush();

      // Must subscribe to the isolated pair wallet, never using cross balance for isolated sizing.
      expect(f.accountKeys.at(-1)).toMatchObject({
        account_id: 'a1',
        exchange: 'binance',
        market: 'margin',
        type: 'balances',
        wallet: 'isolated',
        symbol: 'BTC/USDT',
      });
      const estimateText = document.querySelector('[data-pm-order-estimate]')!.textContent!;
      expect(estimateText).toContain('50.00 USDT');
      expect(estimateText).not.toContain('100,000');
      expect(estimateText).toContain('0.2 BTC');
      expect(estimateText).toContain('Borrowed');
      expect(estimateText).toContain('0.1 BTC');
      expect(estimateText).toContain('Interest');
      expect(estimateText).toContain('0.002 BTC');

      // Buying 1 BTC (100 USDT) with No loan is blocked by the pair's 50 USDT balance despite 100,000 USDT in cross!
      type('1');
      fireEvent.click(side('buy'));
      await ready();
      expect(screen.getByText('Not enough USDT: the buy needs 100, 50 available')).toBeTruthy();
      expect(placed(query)).toEqual([]);

      // Switching to Borrow what is missing allows the order and sends margin_mode: 'isolated' and loan: 'borrow'.
      fireEvent.click(screen.getByRole('radio', { name: 'Borrow what is missing' }));
      flush();
      fireEvent.click(side('buy'));
      await ready();
      expect(placed(query)[0]).toMatchObject({
        market: 'margin',
        symbol: 'BTC/USDT',
        side: 'buy',
        amount: 1,
        margin_mode: 'isolated',
        loan: 'borrow',
      });
      // Loan resets to none after placing so the next order never borrows by accident.
      expect(document.querySelector('[data-pm-order-loan]')!.getAttribute('data-pm-order-loan')).toBe('none');
    });

    it('shows unknown borrowed and interest as em dashes when the exchange reports null', async () => {
      const { f } = mountMargin();
      f.setBalancesByKey((k) => {
        if (k.wallet === 'isolated' && k.symbol === 'BTC/USDT') {
          return {
            account_id: 'a1',
            exchange: 'binance',
            wallet: 'isolated',
            symbol: 'BTC/USDT',
            ts_us: 1 as never,
            ts_precision: 'ms',
            balances: [
              { currency: 'USDT', free: 50, used: 0, total: 50, borrowed: null, interest: null },
              { currency: 'BTC', free: 0.2, used: 0, total: 0.2, borrowed: null, interest: null },
            ],
          };
        }
        return null;
      });
      await ready();
      fireEvent.click(screen.getByRole('radio', { name: 'Isolated' }));
      flush();
      const rows = Array.from(document.querySelectorAll('[data-pm-order-estimate] dt')).map((dt) => [
        dt.textContent,
        dt.nextElementSibling?.textContent,
      ]);
      expect(rows).toContainEqual(['Borrowed', '—']);
      expect(rows).toContainEqual(['Interest', '—']);
    });

    it('refuses unsupported margin pairs and never subscribes to cross balances', async () => {
      const { f, query } = mountMargin({ ...MARGIN_INFO, margin_modes: [], margin_loans: [] });
      await ready();
      expect(document.querySelector('[data-pm-order-margin-unsupported]')!.textContent).toMatch(/does not support margin orders/i);
      expect(side('buy').disabled).toBe(true);
      expect(side('sell').disabled).toBe(true);
      expect(f.accountKeys).toEqual([]);
      expect(placed(query)).toEqual([]);
    });
  });
});

describe('margin mode and loan in Place Order (#495)', () => {
  const loanRadio = (label: string) => screen.getByRole('radio', { name: label });
  const note = (what: 'stop-note' | 'protection') => document.querySelector(`[data-pm-order-${what}]`)?.textContent ?? '';
  const outcome = () => document.querySelector('[data-pm-order-outcome]')?.textContent ?? '';
  const protect = (percent: 'Take profit' | 'Stop loss') => {
    const at = percent === 'Take profit' ? 0 : 1;
    fireEvent.click(document.querySelectorAll('[data-pm-order-protection] [role="switch"]')[at]!);
    flush();
    fireEvent.input(screen.getByLabelText(`${percent} percent`), { target: { value: '2' } });
    flush();
  };
  const buy = async () => {
    fireEvent.click(side('buy'));
    await tick();
    await tick();
    flush();
  };

  it('shows no margin mode or loan field on spot and futures, and sends neither field outside margin', async () => {
    const spotRun = setup();
    await ready();
    expect(document.querySelector('[data-pm-order-margin]')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Loan' })).toBeNull();
    type('0.1');
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(spotRun.query)[0]).not.toHaveProperty('margin_mode');
    expect(placed(spotRun.query)[0]).not.toHaveProperty('loan');
    cleanup();

    const futRun = setup({ futures: true });
    await ready();
    expect(document.querySelector('[data-pm-order-margin]')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Loan' })).toBeNull();
    type('2');
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(futRun.query)[0]).not.toHaveProperty('margin_mode');
    expect(placed(futRun.query)[0]).not.toHaveProperty('loan');
  });

  it('shows only margin modes reported by market.info and starts on Cross and No loan without saving config', async () => {
    const crossOnly = setup({ margin: true, info: { ...MARGIN, margin_modes: ['cross'] } });
    await ready();
    expect(document.querySelector('[data-pm-order-margin-mode="cross"]')?.textContent).toContain('Cross');
    expect(document.body.textContent).not.toContain('Isolated');
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');
    expect(crossOnly.writes).toEqual([]);
    cleanup();

    const { writes } = setup({ margin: true, info: { ...MARGIN, margin_modes: ['cross', 'isolated'] } });
    await ready();
    expect(document.querySelector('[data-pm-order-margin-mode="cross"]')?.textContent).toContain('Cross');
    expect(screen.getByRole('radio', { name: 'Cross' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Isolated' }).getAttribute('aria-checked')).toBe('false');
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');
    expect(loanRadio('Borrow what is missing').getAttribute('aria-checked')).toBe('false');
    expect(loanRadio('Repay debt').getAttribute('aria-checked')).toBe('false');

    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    expect(loanRadio('Borrow what is missing').getAttribute('aria-checked')).toBe('true');

    // Switching margin mode resets loan back to No loan without saving widget config.
    fireEvent.click(screen.getByRole('radio', { name: 'Isolated' }));
    flush();
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');
    expect(writes).toEqual([]);
  });

  it('hides loan choices that market.info does not offer for the exchange and blocks unsupported margin exchanges', async () => {
    setup({ margin: true, exchange: 'bybit', info: { ...MARGIN, exchange: 'bybit', margin_loans: ['none', 'borrow'] } });
    await ready();
    expect(screen.queryByRole('radio', { name: 'No loan' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Borrow what is missing' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Repay debt' })).toBeNull();
    cleanup();

    const unsup = setup({ margin: true, exchange: 'htx', info: { ...MARGIN, exchange: 'htx', margin_modes: [], margin_loans: [] } });
    await ready();
    expect(document.querySelector('[data-pm-order-margin-mode]')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Loan' })).toBeNull();
    expect(side('buy').disabled).toBe(true);
    expect(side('sell').disabled).toBe(true);
    expect(document.body.textContent).toMatch(/does not support margin orders/i);
    expect(placed(unsup.query)).toEqual([]);
  });

  it('blocks sizes above free balance with No loan and allows them with Borrow what is missing', async () => {
    const { query } = setup({ margin: true, config: { defaultType: 'limit' } });
    await ready();
    type('100', 'price');
    type('15');
    // 15 * 100 = 1500 USDT > 1000 USDT free -> blocked under No loan.
    fireEvent.click(side('buy'));
    await ready();
    expect(screen.getByText('Not enough USDT: the buy needs 1500, 1000 available')).toBeTruthy();
    expect(placed(query)).toEqual([]);

    // Switching to Borrow what is missing allows the order above free balance and sends margin_mode + loan.
    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(query)[0]).toMatchObject({
      market: 'margin',
      margin_mode: 'cross',
      loan: 'borrow',
      side: 'buy',
      type: 'limit',
      amount: 15,
      price: 100,
    });
  });

  it('shows the borrowed amount and currency for limit orders, interest warning, and estimate wording for market orders', async () => {
    setup({ margin: true, config: { defaultType: 'limit' } });
    await ready();
    type('100', 'price');
    type('15');
    expect(document.querySelector('[data-pm-order-borrow]')).toBeNull();

    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    const limitBox = document.querySelector('[data-pm-order-borrow]')!;
    expect(limitBox.textContent).toContain('500.00 USDT');
    expect(limitBox.textContent).toContain('14.5 BTC');
    expect(limitBox.textContent).toMatch(/interest runs until the loan is repaid/i);
    expect(limitBox.textContent).not.toMatch(/estimate/i);

    fireEvent.click(screen.getByRole('radio', { name: 'Market' }));
    flush();
    const marketBox = document.querySelector('[data-pm-order-borrow]')!;
    expect(marketBox.textContent).toContain('500.00 USDT');
    expect(marketBox.textContent).toMatch(/estimate/i);
    expect(marketBox.textContent).toMatch(/interest runs until the loan is repaid/i);
  });

  it('resets loan back to No loan after each placed order', async () => {
    const { query } = setup({ margin: true, config: { defaultType: 'limit' } });
    await ready();
    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    type('100', 'price');
    type('15');
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(query)[0]).toMatchObject({ margin_mode: 'cross', loan: 'borrow' });
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');

    // Repay debt also resets back to No loan after placing an order.
    fireEvent.click(loanRadio('Repay debt'));
    flush();
    type('100', 'price');
    type('0.2');
    fireEvent.click(side('sell'));
    await ready();
    expect(placed(query)[1]).toMatchObject({ margin_mode: 'cross', loan: 'repay' });
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');
  });

  it('resets loan back to No loan on a change of symbol, account or exchange', async () => {
    const f = fakeData();
    const query = vi.fn(async (name: string, input: Record<string, unknown>) =>
      name === 'market.info'
        ? { ...MARGIN, exchange: String(input.exchange), symbol: String(input.symbol), base: String(input.symbol).split('/')[0] }
        : null,
    );
    const { env } = envFor('orderForm', {}, f.data, {
      bus: { query, conditionals: () => [], accounts: () => [], accountsUnavailable: () => [] } as never,
      group: { account: 'a1', exchange: 'binance', market: 'margin', trading_pair: 'BTC/USDT' },
    });
    const [account, setAccount] = createSignal('a1');
    const [exchange, setExchange] = createSignal('binance');
    const [pair, setPair] = createSignal('BTC/USDT');
    render(() => {
      const instrument = createMemo(() => ({ exchange: exchange(), market: 'margin' as never, symbol: pair() }));
      return (
        <OrderForm
          {...env}
          group={() => ({ ...env.group()!, account: account(), exchange: exchange(), market: 'margin', trading_pair: pair() })}
          instrument={instrument}
        />
      );
    });
    f.setTicker({ last: 100 });
    f.setBalances([
      { currency: 'USDT', free: 1000 },
      { currency: 'BTC', free: 0.5 },
    ]);
    await ready();

    // Symbol change resets loan to No loan.
    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    expect(loanRadio('Borrow what is missing').getAttribute('aria-checked')).toBe('true');
    setPair('ETH/USDT');
    await ready();
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');

    // Account change resets loan to No loan.
    fireEvent.click(loanRadio('Repay debt'));
    flush();
    expect(loanRadio('Repay debt').getAttribute('aria-checked')).toBe('true');
    setAccount('a2');
    await ready();
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');

    // Exchange change resets loan to No loan.
    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    expect(loanRadio('Borrow what is missing').getAttribute('aria-checked')).toBe('true');
    setExchange('kucoin');
    await ready();
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');
  });

  it('does not auto-select Borrow when No loan is unavailable, blocks until selected, and clears after an order', async () => {
    const { query } = setup({
      margin: true,
      info: { ...MARGIN, margin_modes: ['cross'], margin_loans: ['borrow'] },
      config: { defaultType: 'market' },
    });
    await ready();
    expect(screen.queryByRole('radio', { name: 'No loan' })).toBeNull();
    expect(loanRadio('Borrow what is missing').getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('[data-pm-order-borrow]')).toBeNull();
    expect(document.querySelector('[data-pm-order-loan-required]')).toBeTruthy();

    // Above free balance must not bypass funds check or place a borrowing order automatically.
    type('15');
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(query)).toEqual([]);

    // Even within free balance, submission stays blocked until the user explicitly chooses a loan option.
    type('0.5');
    fireEvent.click(side('buy'));
    await ready();
    expect(outcome()).toContain('Not sent');
    expect(outcome()).toMatch(/choose a loan option/i);
    expect(placed(query)).toEqual([]);

    // Explicitly selecting Borrow allows placement, then resets back to unselected after fill.
    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    expect(loanRadio('Borrow what is missing').getAttribute('aria-checked')).toBe('true');
    type('15');
    expect(document.querySelector('[data-pm-order-borrow]')?.textContent).toContain('500.00 USDT');
    fireEvent.click(side('buy'));
    await ready();
    expect(placed(query)).toHaveLength(1);
    expect(placed(query)[0]).toMatchObject({ market: 'margin', margin_mode: 'cross', loan: 'borrow', amount: 15 });
    expect(loanRadio('Borrow what is missing').getAttribute('aria-checked')).toBe('false');
  });

  it('gates loan controls, borrow estimate, and loan funds check to entry orders rather than Stop', async () => {
    const { query } = setup({ margin: true, config: { defaultType: 'limit' } });
    await ready();
    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    type('100', 'price');
    type('15');
    expect(document.querySelector('[data-pm-order-borrow]')?.textContent).toContain('500.00 USDT');

    fireEvent.click(screen.getByRole('radio', { name: 'Stop' }));
    flush();
    expect(screen.queryByRole('radiogroup', { name: 'Loan' })).toBeNull();
    expect(document.querySelector('[data-pm-order-borrow]')).toBeNull();
    fireEvent.click(side('buy'));
    await ready();
    expect(screen.getByText('Not enough USDT: the buy needs 1500, 1000 available')).toBeTruthy();
    expect(placed(query)).toEqual([]);
    expect(query.mock.calls.some(([n]) => n === 'conditional.create')).toBe(false);
  });

  it('rejects server-held protection on margin before placing the entry, while keeping plain margin orders working', async () => {
    const { query } = setup({
      margin: true,
      config: { defaultType: 'market' },
      conditionalError: 'Binance does not support server-held conditional orders on margin.',
    });
    await ready();
    type('0.1');
    protect('Stop loss');
    expect(note('protection')).toMatch(/not supported on margin/i);
    await buy();
    expect(outcome()).toContain('Not sent');
    expect(outcome()).toMatch(/not supported on margin/i);
    expect(placed(query)).toEqual([]);
    expect(query.mock.calls.some(([n]) => n === 'conditional.create')).toBe(false);

    // Turning off protection lets a plain margin order go through cleanly.
    fireEvent.click(document.querySelectorAll('[data-pm-order-protection] [role="switch"]')[1]!);
    flush();
    await buy();
    expect(placed(query)).toHaveLength(1);
    expect(placed(query)[0]).toMatchObject({ market: 'margin', margin_mode: 'cross', loan: 'none', amount: 0.1 });
  });

  it('preserves a newer loan choice made after switching target or radio while a margin order is pending, and resets on uninterrupted completion', async () => {
    const f = fakeData();
    const pendingPlaces: Array<(v: unknown) => void> = [];
    const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
      if (name === 'market.info') {
        return { ...MARGIN, exchange: String(input.exchange), symbol: String(input.symbol), base: String(input.symbol).split('/')[0] };
      }
      if (name === 'orders.place') {
        return new Promise((resolve) => pendingPlaces.push(resolve));
      }
      throw new Error(name);
    });
    const { env } = envFor('orderForm', { defaultType: 'limit' }, f.data, {
      bus: { query, conditionals: () => [], accounts: () => [], accountsUnavailable: () => [] } as never,
      group: { account: 'a1', exchange: 'binance', market: 'margin', trading_pair: 'BTC/USDT' },
    });
    const [account, setAccount] = createSignal('a1');
    const [pair, setPair] = createSignal('BTC/USDT');
    render(() => {
      const instrument = createMemo(() => ({ exchange: 'binance', market: 'margin' as never, symbol: pair() }));
      return (
        <OrderForm
          {...env}
          group={() => ({ ...env.group()!, account: account(), exchange: 'binance', market: 'margin', trading_pair: pair() })}
          instrument={instrument}
        />
      );
    });
    f.setTicker({ last: 100 });
    f.setBalances([
      { currency: 'USDT', free: 1000 },
      { currency: 'BTC', free: 0.5 },
      { currency: 'ETH', free: 1 },
    ]);
    await ready();

    // Start a margin order for target A (a1, BTC/USDT) with Borrow.
    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    type('100', 'price');
    type('15');
    fireEvent.click(side('buy'));
    await ready();
    expect(pendingPlaces).toHaveLength(1);
    expect(placed(query)[0]).toMatchObject({ account_id: 'a1', symbol: 'BTC/USDT', market: 'margin', loan: 'borrow' });

    // Switch to target B (a2, ETH/USDT) and choose Repay while target A's request is still in flight.
    setAccount('a2');
    setPair('ETH/USDT');
    await ready();
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(loanRadio('Repay debt'));
    flush();
    expect(loanRadio('Repay debt').getAttribute('aria-checked')).toBe('true');

    // Resolving target A must not reset target B's newer Repay selection.
    pendingPlaces[0]!({ id: 'n1', status: 'closed', filled: 15, amount: 15 });
    await ready();
    expect(document.querySelector('[data-pm-order-outcome="ok"]')).toBeTruthy();
    expect(loanRadio('Repay debt').getAttribute('aria-checked')).toBe('true');
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('false');

    // A normal uninterrupted margin order on target B still resets back to No loan.
    type('100', 'price');
    type('0.2');
    fireEvent.click(side('sell'));
    await ready();
    expect(pendingPlaces).toHaveLength(2);
    expect(placed(query)[1]).toMatchObject({ account_id: 'a2', symbol: 'ETH/USDT', market: 'margin', loan: 'repay' });
    pendingPlaces[1]!({ id: 'n2', status: 'closed', filled: 0.2, amount: 0.2 });
    await ready();
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('true');

    // Selecting a different loan via keyboard navigation while in flight also prevents reset.
    fireEvent.click(loanRadio('Borrow what is missing'));
    flush();
    type('100', 'price');
    type('1');
    fireEvent.click(side('buy'));
    await ready();
    expect(pendingPlaces).toHaveLength(3);
    const borrowRadio = loanRadio('Borrow what is missing');
    borrowRadio.focus();
    fireEvent.keyDown(screen.getByRole('radiogroup', { name: 'Loan' }), { key: 'ArrowDown' });
    flush();
    expect(loanRadio('Repay debt').getAttribute('aria-checked')).toBe('true');
    pendingPlaces[2]!({ id: 'n3', status: 'closed', filled: 1, amount: 1 });
    await ready();
    expect(loanRadio('Repay debt').getAttribute('aria-checked')).toBe('true');
    expect(loanRadio('No loan').getAttribute('aria-checked')).toBe('false');
  });
});
