import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { MarketInfo } from '@profitmaker/types/contract';
import OrderForm from './orderform/OrderForm';
import DomLadder from './dom/DomLadder';
import Scalper from './scalper/Scalper';
import { envFor, fakeData, tick } from './testing';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { createPrefs, type Prefs } from '../state/prefs';
import { leverageKey } from '../trading/leverage';

afterEach(cleanup);

const PAIR = 'BTC/USDT:USDT';
const INFO: MarketInfo = {
  exchange: 'kucoin', market: 'futures', symbol: PAIR, base: 'BTC', quote: 'USDT', settle: 'USDT', active: true, contract: true, linear: true, inverse: false,
  contract_size: 1, expiry_ts_us: null, price_step: 0.1, amount_step: 0.001, min_amount: 0.001, max_amount: null, min_cost: null, min_price: null, max_price: null, order_leverage: true,
} as MarketInfo;
const keyOf = (account_id: string, symbol = PAIR) => leverageKey({ account_id, exchange: 'kucoin', market: 'futures', symbol });

const newPrefs = () => createPrefs(createDocHost({ backend: memoryBackend() }));

function setup(widget: 'orderForm' | 'dom' | 'scalper', opts: { info?: Partial<MarketInfo> | Error; prefs?: Prefs; config?: Record<string, unknown>; max?: number | null | Error } = {}) {
  const f = fakeData();
  const prefs = opts.prefs ?? newPrefs();
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'market.info') {
      if (opts.info instanceof Error) throw opts.info;
      return { ...INFO, ...opts.info, symbol: input.symbol };
    }
    if (name === 'account.leverageMarkets') {
      if (opts.max instanceof Error) throw opts.max;
      return { account_id: input.account_id, exchange: 'kucoin', markets: [{ symbol: PAIR, market_type: 'swap', min_leverage: 1, max_leverage: opts.max === undefined ? 100 : opts.max }] };
    }
    if (name === 'orders.place') return { id: 'n1', status: 'open', filled: 0, average: null, ...input };
    if (name === 'conditional.create') return { id: 'c1', status: 'active', sign_in_until_ts_us: null, without_sign_in_until_ts_us: null, ...input };
    throw new Error(name);
  });
  const [account, setAccount] = createSignal('a1');
  const [pair, setPair] = createSignal(PAIR);
  const { env, notices } = envFor(widget, opts.config ?? {}, f.data, { prefs, bus: { query, conditionals: () => [], accounts: () => [{ id: 'a1' }, { id: 'a2' }], accountsUnavailable: () => [] } as never, group: { id: 'g', account: 'a1', exchange: 'kucoin', market: 'futures', trading_pair: PAIR } });
  const Body = { orderForm: OrderForm, dom: DomLadder, scalper: Scalper }[widget];
  render(() => (
    <Body {...env} group={() => ({ ...env.group()!, account: account(), trading_pair: pair() })} instrument={() => ({ ...env.instrument()!, symbol: pair() })} />
  ));
  f.setTicker({ last: 100 });
  f.setBook({ bids: [[100, 1], [98, 2]], asks: [[102, 1.5], [104, 1]] });
  return { f, prefs, query, notices, setAccount, setPair };
}

async function ready() {
  for (let i = 0; i < 3; i++) {
    await tick();
    flush();
  }
}
const sent = (q: ReturnType<typeof vi.fn>, name = 'orders.place') => q.mock.calls.filter(([n]) => n === name).map(([, i]) => i as Record<string, unknown>);
const field = (name: string) => document.querySelector(`[data-pm-order-field="${name}"]`) as HTMLInputElement | null;
const typeIn = (el: HTMLInputElement, value: string) => {
  fireEvent.input(el, { target: { value } });
  flush();
};
const click = async (el: Element) => {
  fireEvent.click(el);
  await ready();
};
const side = (s: 'buy' | 'sell') => document.querySelector(`[data-pm-order-side="${s}"]`)!;
const box = () => screen.queryByLabelText('Order leverage') as HTMLInputElement | null;

describe('the leverage in Place Order', () => {
  it('goes out with the entry and is remembered for the account and the pair', async () => {
    const { query, prefs } = setup('orderForm');
    await ready();
    expect(query).toHaveBeenCalledWith('account.leverageMarkets', { account_id: 'a1', exchange: 'kucoin', market_type: 'swap' });
    typeIn(field('amount')!, '2');
    typeIn(field('leverage')!, '20');
    expect(document.querySelector('[data-pm-order-estimate]')!.textContent).toContain('Margin (20x)10.00 USDT');
    fireEvent.blur(field('leverage')!);
    flush();
    expect(prefs.state.order_leverage).toEqual({ [keyOf('a1')]: 20 });
    await click(side('buy'));
    expect(sent(query)[0]).toMatchObject({ symbol: PAIR, amount: 2, leverage: 20 });
  });

  it('leaves the exchange its default while the field is empty', async () => {
    const { query } = setup('orderForm');
    await ready();
    expect(field('leverage')!.placeholder).toBe('Exchange default');
    typeIn(field('amount')!, '1');
    await click(side('buy'));
    expect(sent(query)[0]).not.toHaveProperty('leverage');
  });

  it('sends nothing above the limit of the exchange', async () => {
    const { query, prefs } = setup('orderForm');
    await ready();
    typeIn(field('amount')!, '1');
    typeIn(field('leverage')!, '101');
    fireEvent.blur(field('leverage')!);
    await click(side('buy'));
    expect(document.body.textContent).toContain('Leverage is a whole number from 1 to 100');
    expect(sent(query)).toEqual([]);
    expect(prefs.state.order_leverage).toEqual({});
  });

  it('works without the list of limits', async () => {
    const { query } = setup('orderForm', { max: new Error('no list') });
    await ready();
    typeIn(field('amount')!, '1');
    typeIn(field('leverage')!, '125');
    await click(side('sell'));
    expect(sent(query)[0]).toMatchObject({ leverage: 125 });
  });

  it('is not there where the exchange keeps the leverage, nor for an order that only reduces', async () => {
    const prefs = newPrefs();
    prefs.set('order_leverage', { [keyOf('a1')]: 7 });
    const kept = setup('orderForm', { prefs, info: { order_leverage: false } });
    await ready();
    expect(field('leverage')).toBe(null);
    typeIn(field('amount')!, '1');
    await click(side('buy'));
    expect(sent(kept.query)[0]).not.toHaveProperty('leverage');
    cleanup();
    const reducing = setup('orderForm', { prefs, config: { reduceOnly: true } });
    await ready();
    expect(field('leverage')).toBe(null);
    typeIn(field('amount')!, '1');
    await click(side('sell'));
    expect(sent(reducing.query)[0]).toMatchObject({ reduce_only: true });
    expect(sent(reducing.query)[0]).not.toHaveProperty('leverage');
  });

  it('drops a typed leverage with the account and the pair it was typed for', async () => {
    const prefs = newPrefs();
    prefs.set('order_leverage', { [keyOf('a2')]: 5 });
    const { setAccount, setPair } = setup('orderForm', { prefs });
    await ready();
    typeIn(field('leverage')!, '33');
    setAccount('a2');
    await ready();
    expect(field('leverage')!.value).toBe('5');
    typeIn(field('leverage')!, '44');
    setPair('ETH/USDT:USDT');
    await ready();
    expect(field('leverage')!.value).toBe('');
    // Nothing is kept for either pair, so both saved values are the same: the text still goes.
    typeIn(field('leverage')!, '55');
    setPair('SOL/USDT:USDT');
    await ready();
    expect(field('leverage')!.value).toBe('');
  });

  it('withdraws the confirmation and names the leverage in the question', async () => {
    const { query } = setup('orderForm', { config: { confirm: true } });
    await ready();
    typeIn(field('amount')!, '1');
    typeIn(field('leverage')!, '3');
    await click(side('buy'));
    expect(document.querySelector('[data-pm-order-confirm]')!.textContent).toContain(', 3x');
    typeIn(field('leverage')!, '30');
    await ready();
    expect(document.querySelector('[data-pm-order-confirm]')).toBe(null);
    expect(sent(query)).toEqual([]);
  });

  it('goes with a stop kept by the server', async () => {
    const { query } = setup('orderForm');
    await ready();
    await click(screen.getByText('Stop'));
    typeIn(field('amount')!, '1');
    typeIn(field('price')!, '120');
    typeIn(field('leverage')!, '8');
    await click(side('buy'));
    expect(sent(query, 'conditional.create')[0]).toMatchObject({ kind: 'trigger', side: 'buy', leverage: 8 });
  });
});

describe('the leverage in the DOM Ladder and the Scalper', () => {
  it('is the one Place Order remembered, and a change goes back', async () => {
    const prefs = newPrefs();
    prefs.set('order_leverage', { [keyOf('a1')]: 12 });
    const { query } = setup('dom', { prefs });
    await ready();
    expect(box()!.value).toBe('12');
    await click(screen.getByText('Buy'));
    expect(sent(query)[0]).toMatchObject({ side: 'buy', type: 'market', leverage: 12 });
    expect(document.querySelector('[data-pm-dom-status]')!.textContent).toContain(', 12x: open');
    typeIn(box()!, '15');
    fireEvent.change(box()!);
    flush();
    expect(prefs.state.order_leverage).toEqual({ [keyOf('a1')]: 15 });
    typeIn(box()!, '');
    fireEvent.change(box()!);
    flush();
    expect(prefs.state.order_leverage).toEqual({});
  });

  it('sends the remembered one before the trading rules arrive', async () => {
    const prefs = newPrefs();
    prefs.set('order_leverage', { [keyOf('a1')]: 12 });
    const { query } = setup('dom', { prefs, info: new Error('no answer') });
    await ready();
    await click(screen.getByText('Sell'));
    expect(sent(query)[0]).toMatchObject({ side: 'sell', leverage: 12 });
  });

  it('refuses an order with a leverage that is none', async () => {
    const { query, notices } = setup('dom');
    await ready();
    typeIn(box()!, '0');
    expect(box()!.getAttribute('aria-invalid')).toBe('true');
    await click(screen.getByText('Buy'));
    expect(sent(query)).toEqual([]);
    expect(JSON.stringify(notices)).toContain('Leverage is a whole number from 1 to 100');
  });

  it('is not shown where the exchange keeps it', async () => {
    const { query } = setup('dom', { info: { order_leverage: false } });
    await ready();
    expect(box()).toBe(null);
    await click(screen.getByText('Buy'));
    expect(sent(query)[0]).not.toHaveProperty('leverage');
  });

  it('goes out from the Scalper too', async () => {
    const prefs = newPrefs();
    prefs.set('order_leverage', { [keyOf('a1')]: 9 });
    const { query } = setup('scalper', { prefs });
    await ready();
    expect(box()!.value).toBe('9');
    await click(screen.getAllByText('Buy')[0]!);
    expect(sent(query)[0]).toMatchObject({ side: 'buy', leverage: 9 });
  });
});
