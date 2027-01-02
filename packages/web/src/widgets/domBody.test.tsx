import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { ConditionalOrder, Order, Position, Trade } from '@profitmaker/types/contract';
import DomLadder from './dom/DomLadder';
import DomSettings from './dom/DomSettings';
import { envFor, fakeData, tick } from './testing';
import { ApiError } from '../server/http';
import { orUnknownOutcome } from '../server/unknownOutcome';

afterEach(cleanup);

const book = { bids: [[100, 1], [98.2, 2], [96.4, 1]] as [number, number][], asks: [[101.8, 1.5], [103.6, 1]] as [number, number][] };
const prices = () => [...document.querySelectorAll('[data-pm-price]')].map((e) => Number(e.getAttribute('data-pm-price')));
const row = (price: number) => document.querySelector(`[data-pm-price="${price}"]`)!;
const cell = (price: number, kind: string) => row(price).querySelector(`[data-pm-cell="${kind}"]`) as HTMLButtonElement;

const cond = (o: Partial<ConditionalOrder> = {}): ConditionalOrder => ({
  id: 'c1', account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 0.5, kind: 'stop_loss', when: 'below',
  trigger_price: 96.4, trail_percent: null, trail_amount: null, peak_price: null, order_type: 'market', limit_price: null, reduce_only: false,
  oco_group: null, status: 'active', order_id: null, message: null, created_ts_us: 0, updated_ts_us: 0, fired_ts_us: null, ...o,
});

function setup(opts: { account?: string | null; orders?: Order[]; conditionals?: ConditionalOrder[]; sandbox?: boolean } = {}) {
  const f = fakeData();
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'orders.place') return { id: 'n1', status: 'open', ...input };
    if (name === 'orders.cancel') return { account_id: 'a1', order_id: input.order_id, order: null };
    if (name === 'orders.cancelAll') return { account_id: 'a1', canceled: ['o1'], failed: [] };
    if (name === 'conditional.cancel') return { id: input.id, status: 'canceled' };
    throw new Error(name);
  });
  const { env, writes, notices } = envFor('dom', {}, f.data, {
    bus: { query, conditionals: () => opts.conditionals ?? [], accounts: () => [{ id: 'a1', exchange: 'binance', label: 'Main', read_only: false, access_level: 'trade', shared: false, ...(opts.sandbox ? { sandbox: true } : {}) }] } as never,
    group: { account: opts.account === undefined ? 'a1' : opts.account },
  });
  render(() => <DomLadder {...env} />);
  if (opts.orders) f.setOrders(opts.orders);
  f.setBook(book);
  flush();
  return { f, query, writes, notices };
}

describe('DOM Ladder body', () => {
  it('draws a grid on readable prices from the book, grouped from its gaps', async () => {
    setup();
    await tick();
    // Tick 1 (the smallest gap, 1.8, to a power of ten), gaps of 1.8: the step is 2.
    const p = prices();
    expect(p.length).toBeGreaterThan(4);
    expect(p.every((x) => x % 2 === 0)).toBe(true);
    expect(cell(100, 'bid').textContent).toBe('1.00');
    expect(cell(98, 'bid').textContent).toBe('2.00');
    expect(cell(102, 'ask').textContent).toBe('1.50');
    expect((screen.getByLabelText('Price step') as HTMLSelectElement).value).toBe('auto');
  });

  it('places a limit order on a click in a cell and reads the account again', async () => {
    const { f, query } = setup();
    await tick();
    fireEvent.click(cell(98, 'bid'));
    await tick();
    expect(query).toHaveBeenCalledWith('orders.place', { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.001, price: 98 });
    expect(f.refreshed).toContain('a1');
    flush();
    expect(document.querySelector('[data-pm-dom-status]')!.textContent).toContain('buy limit 0.001 @ 98: open');
  });

  it('says an order without an answer is not confirmed (#348)', async () => {
    const { query, notices } = setup();
    query.mockRejectedValueOnce(orUnknownOutcome('orders.place', new ApiError('NETWORK', 'the stream closed', 0, true)));
    await tick();
    fireEvent.click(cell(98, 'bid'));
    await tick();
    flush();
    expect(document.querySelector('[data-pm-dom-status]')!.textContent).toContain('not confirmed');
    expect(JSON.stringify(notices)).toContain('check the open orders and positions');
  });

  it('only shows the market without an account, and says why on a trade click', async () => {
    const { f, query, notices } = setup({ account: null });
    await tick();
    expect(f.accountKeys).toEqual([]);
    expect(screen.getByText('no account: view only')).toBeTruthy();
    fireEvent.click(cell(100, 'bid'));
    fireEvent.click(screen.getByText('Buy'));
    await tick();
    expect(query).not.toHaveBeenCalled();
    expect(notices.map((n) => n.title)).toEqual(['No account selected', 'No account selected']);
  });

  it('shows own orders on their rows and cancels them with a click', async () => {
    const mine = [{ id: 'o1', symbol: 'BTC/USDT', side: 'buy', status: 'open', price: 98.2, amount: 0.5, filled: 0, remaining: 0.5 } as Order];
    const { f, query } = setup({ orders: mine });
    await tick();
    expect(f.accountKeys).toEqual([{ account_id: 'a1', exchange: 'binance', market: 'spot', type: 'orders', symbol: 'BTC/USDT' }]);
    expect(cell(98, 'my-bid').textContent).toBe('0.50');
    expect(screen.getByText('1 working')).toBeTruthy();
    fireEvent.click(cell(98, 'my-bid'));
    await tick();
    expect(query).toHaveBeenCalledWith('orders.cancel', { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', order_id: 'o1' });
  });

  it('tags the server\'s conditional orders on their rows and cancels them with a click', async () => {
    const mine = [{ id: 'o1', symbol: 'BTC/USDT', side: 'sell', status: 'open', price: 95, amount: 0.25, filled: 0, remaining: 0.25 } as Order];
    const { query } = setup({ orders: mine, conditionals: [cond(), cond({ id: 'c2', account_id: 'a2' })] });
    await tick();
    // Step 2: a stop loss that fires at or below 96.4 sits on the 96 row, where a sell limit at 95 rounds up to; the other account's order is not shown.
    const c = cell(96, 'my-ask');
    expect(c.textContent).toBe('0.25SL');
    expect(c.title).toBe('Click to cancel:\nyour sell orders at 96\nStop loss: sell 0.50 at ≤ 96.4 (kept by the server)');
    expect(screen.getByText('1 on the server')).toBeTruthy();
    fireEvent.click(c);
    await tick();
    expect(query).toHaveBeenCalledWith('orders.cancel', expect.objectContaining({ order_id: 'o1' }));
    expect(query).toHaveBeenCalledWith('conditional.cancel', { id: 'c1' });
  });

  it('runs the trading hotkeys while it has focus, not while typing the quantity', async () => {
    const { query } = setup();
    await tick();
    const root = document.querySelector('[data-pm-dom]')!;
    fireEvent.keyDown(screen.getByLabelText('Order quantity'), { code: 'KeyT', key: 't' });
    await tick();
    expect(query).not.toHaveBeenCalled();
    fireEvent.keyDown(root, { code: 'KeyT', key: 't' });
    await tick();
    expect(query).toHaveBeenCalledWith('orders.place', expect.objectContaining({ side: 'buy', type: 'market', amount: 0.001 }));
    expect(query.mock.calls[0]![1]).not.toHaveProperty('price');
  });

  it('changes the step with Ctrl+wheel and saves it when the wheel rests', async () => {
    vi.useFakeTimers();
    try {
      const { writes } = setup();
      await vi.advanceTimersByTimeAsync(1);
      const host = document.querySelector('[data-pm-ladder]')!;
      fireEvent.wheel(host, { deltaY: -100, ctrlKey: true });
      flush();
      expect((screen.getByLabelText('Price step') as HTMLSelectElement).value).toBe('5');
      expect(prices().every((x) => x % 5 === 0)).toBe(true);
      expect(writes).toEqual([]);
      await vi.advanceTimersByTimeAsync(500);
      expect(writes).toEqual([{ stepMultiplier: 5, rowHeight: 20 }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the wheel when the instrument comes after mount', async () => {
    const f = fakeData();
    const { env, writes } = envFor('dom', {}, f.data, { group: { account: 'a1' } });
    const [inst, setInst] = createSignal<ReturnType<typeof env.instrument>>(null);
    render(() => <DomLadder {...env} instrument={inst} />);
    flush();
    expect(screen.getByText('No instrument selected')).toBeTruthy();
    setInst({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' });
    f.setBook(book);
    flush();
    await tick();
    const wheel = new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true });
    document.querySelector('[data-pm-ladder]')!.dispatchEvent(wheel);
    flush();
    expect(wheel.defaultPrevented).toBe(true);
    expect((screen.getByLabelText('Price step') as HTMLSelectElement).value).toBe('5');
    expect(writes).toEqual([]);
  });

  it.each([
    { side: 'long', pnl: -2.5, sideColor: 'var(--price-up)', pnlColor: 'var(--price-down)', text: '-2.50' },
    { side: 'short', pnl: 2.5, sideColor: 'var(--price-down)', pnlColor: 'var(--price-up)', text: '+2.50' },
    { side: 'long', pnl: 0, sideColor: 'var(--price-up)', pnlColor: '', text: '+0.00' },
  ] as const)('colors $side position PnL by its own sign ($pnl)', async ({ side, pnl, sideColor, pnlColor, text }) => {
    const f = fakeData();
    const { env } = envFor('dom', {}, f.data, { group: { account: 'a1', market: 'futures', trading_pair: 'BTC/USDT:USDT' } });
    render(() => <DomLadder {...env} />);
    f.setPositions([{ symbol: 'BTC/USDT:USDT', side, contracts: 1, entry_price: 100, unrealized_pnl: pnl, mark_price: 100 + pnl, contract_size: 1 } as Position]);
    f.setBook(book);
    flush();
    await tick();
    const status = document.querySelector('[data-pm-dom-status]')!;
    const sideEl = (status.querySelector('[data-pm-position-side]')
      ?? [...status.querySelectorAll('span')].find((el) => el.textContent?.includes(`${side} 1.00`))) as HTMLElement | null;
    expect(sideEl).toBeTruthy();
    expect(sideEl!.style.color).toBe(sideColor);
    const pnlEl = (status.querySelector('[data-pm-position-pnl]')
      ?? [...status.querySelectorAll('span')].find((el) => el.textContent?.includes('PnL'))) as HTMLElement | null;
    expect(pnlEl).toBeTruthy();
    expect(pnlEl!.style.color).toBe(pnlColor);
    expect(pnlEl!.textContent).toContain(text);
    expect(status.textContent).toContain(`${side} 1.00 @ 100 · PnL ${text}`);
  });

  it('keeps the volume column to recent prints', async () => {
    const { f } = setup();
    const t = (price: number, amount: number, side: 'buy' | 'sell', ts_us: number) => ({ id: String(ts_us), price, amount, side, ts_us }) as Trade;
    f.setTrades([t(99.9, 5, 'sell', 1), t(99.9, 0.25, 'sell', 300_000_000)]);
    flush();
    await tick();
    expect(row(98).lastElementChild!.textContent).toBe('0.25');
  });

  it('shows a Sandbox mark only for sandbox accounts (#505)', async () => {
    setup();
    await tick();
    expect(document.querySelector('[data-pm-sandbox]')).toBeNull();
    cleanup();

    setup({ sandbox: true });
    await tick();
    expect(document.querySelector('[data-pm-sandbox]')?.textContent).toBe('Sandbox');
  });
});

describe('DOM Ladder settings', () => {
  it('rebinds a hotkey by pressing the new key', async () => {
    const f = fakeData();
    const { env } = envFor('dom', {}, f.data);
    render(() => <DomSettings {...env} />);
    fireEvent.click(screen.getByLabelText('Key for Buy at market'));
    flush();
    fireEvent.keyDown(window, { code: 'KeyB', key: 'b' });
    flush();
    expect(env.hotkeys.state.bindings.buyMarket).toBe('B');
    expect(screen.getByLabelText('Key for Buy at market').textContent).toBe('B');
  });
});
