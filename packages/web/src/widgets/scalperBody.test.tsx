import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { MyTrade, Order, Position, Trade } from '@profitmaker/types/contract';
import Scalper from './scalper/Scalper';
import ScalperSettings from './scalper/ScalperSettings';
import { envFor, fakeData, tick } from './testing';

afterEach(cleanup);

// Tick 1, gaps of 1.8: the automatic step is 2; the mid (100.9) puts row 50 (price 100) in the middle.
const book = { bids: [[100, 1], [98.2, 2], [96.4, 1]] as [number, number][], asks: [[101.8, 1.5], [103.6, 1]] as [number, number][] };
const W = 300;
const H = 200;

type Span = { sent: number; read: number };

function setup(opts: { account?: string | null; market?: string; orders?: Order[]; positions?: Position[]; fills?: MyTrade[]; trades?: Trade[]; config?: Record<string, unknown>; spans?: { positions?: Span; myTrades?: Span }; sandbox?: boolean } = {}) {
  const f = fakeData();
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'orders.place') return { id: 'n1', status: 'open', ...input };
    if (name === 'orders.cancel') return { account_id: 'a1', order_id: input.order_id, order: null };
    if (name === 'orders.cancelAll') return { account_id: 'a1', canceled: ['o1'], failed: [] };
    throw new Error(name);
  });
  const group = { account: opts.account === undefined ? 'a1' : opts.account, ...(opts.market ? { market: opts.market, trading_pair: 'BTC/USDT:USDT' } : {}) };
  const { env, writes, notices } = envFor('scalper', opts.config ?? {}, f.data, {
    bus: { query, accounts: () => [{ id: 'a1', exchange: 'binance', label: 'Main', read_only: false, access_level: 'trade', shared: false, ...(opts.sandbox ? { sandbox: true } : {}) }] } as never,
    group,
  });
  render(() => <Scalper {...env} />);
  if (opts.spans) f.setReadSpans(opts.spans);
  if (opts.orders) f.setOrders(opts.orders);
  if (opts.positions) f.setPositions(opts.positions);
  if (opts.fills) f.setMyTrades(opts.fills);
  if (opts.trades) f.setTrades(opts.trades);
  f.setBook(book);
  flush();
  const bookPane = document.querySelector('[data-pm-pane="book"]') as HTMLElement;
  vi.spyOn(bookPane, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  const root = document.querySelector('[data-pm-scalper]') as HTMLElement;
  return { f, query, writes, notices, bookPane, root };
}

/** The middle of row `k` rows above the middle one. */
const rowY = (k: number) => H / 2 - k * 18;

describe('Scalper body', () => {
  it('places a limit order on the row clicked, at the row price, on the side clicked', async () => {
    const { f, query, bookPane } = setup();
    await tick();
    fireEvent.click(bookPane, { clientX: 100, clientY: rowY(0) + 7 });
    await tick();
    expect(query).toHaveBeenCalledWith('orders.place', { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.001, price: 100 });
    // Above the middle on the bid side is still a buy: the side comes from where the click is, not from the screen middle.
    fireEvent.click(bookPane, { clientX: 100, clientY: rowY(2) });
    await tick();
    expect(query).toHaveBeenLastCalledWith('orders.place', expect.objectContaining({ side: 'buy', price: 104 }));
    fireEvent.click(bookPane, { clientX: 200, clientY: rowY(1) });
    await tick();
    expect(query).toHaveBeenLastCalledWith('orders.place', expect.objectContaining({ side: 'sell', type: 'limit', price: 102 }));
    expect(f.refreshed).toContain('a1');
    flush();
    expect(document.querySelector('[data-pm-scalper-status]')!.textContent).toContain('sell limit 0.001 @ 102: open');
  });

  it('cancels your own orders of a row with a click on your size, and only shows the market without an account', async () => {
    const mine = [{ id: 'o1', symbol: 'BTC/USDT', side: 'buy', status: 'open', price: 98.2, amount: 0.5, filled: 0, remaining: 0.5 } as Order];
    const { query, bookPane } = setup({ orders: mine });
    await tick();
    expect(screen.getByText('1 working')).toBeTruthy();
    fireEvent.click(bookPane, { clientX: 10, clientY: rowY(-1) });
    await tick();
    expect(query).toHaveBeenCalledWith('orders.cancel', { account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', order_id: 'o1' });
    // A click on an empty own column does nothing.
    query.mockClear();
    fireEvent.click(bookPane, { clientX: 10, clientY: rowY(3) });
    await tick();
    expect(query).not.toHaveBeenCalled();
    cleanup();

    const view = setup({ account: null });
    await tick();
    expect(view.f.accountKeys).toEqual([]);
    expect(screen.getByText('no account: view only')).toBeTruthy();
    fireEvent.click(view.bookPane, { clientX: 100, clientY: rowY(0) });
    await tick();
    expect(view.query).not.toHaveBeenCalled();
    expect(view.notices.map((n) => n.title)).toEqual(['No account selected']);
  });

  it('toggles panes with the digit keys and saves the layout; trading keys work while it has focus', async () => {
    const { query, writes, root } = setup();
    await tick();
    expect(document.querySelector('[data-pm-pane="tape"]')).toBeNull();
    fireEvent.keyDown(root, { code: 'Digit5', key: '5' });
    flush();
    expect(document.querySelector('[data-pm-pane="tape"]')).not.toBeNull();
    expect(writes.at(-1)).toMatchObject({ layout: { visible: { tape: true } } });
    fireEvent.keyDown(screen.getByLabelText('Order quantity'), { code: 'KeyT', key: 't' });
    await tick();
    expect(query).not.toHaveBeenCalled();
    fireEvent.keyDown(root, { code: 'KeyT', key: 't' });
    await tick();
    expect(query).toHaveBeenCalledWith('orders.place', expect.objectContaining({ side: 'buy', type: 'market', amount: 0.001 }));
  });

  it('changes the step with Ctrl+wheel on the panes and keeps the page from zooming', async () => {
    vi.useFakeTimers();
    try {
      const { writes } = setup();
      await vi.advanceTimersByTimeAsync(1);
      const host = document.querySelector('[data-pm-panes]')!;
      const e = new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true, bubbles: true });
      host.dispatchEvent(e);
      flush();
      expect(e.defaultPrevented).toBe(true);
      expect((screen.getByLabelText('Price step') as HTMLSelectElement).value).toBe('5');
      await vi.advanceTimersByTimeAsync(500);
      expect(writes).toEqual([{ stepMultiplier: 5, rowHeight: 18 }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows today's P&L from the account's fills and the open position", async () => {
    const midnight = Math.floor(Date.now() / 86_400_000) * 86_400_000 * 1000;
    const fill = (n: number, side: 'buy' | 'sell', price: number): MyTrade =>
      ({ id: `f${n}`, symbol: 'BTC/USDT:USDT', side, amount: 1, price, cost: price, ts_us: midnight + n, fee: { currency: 'USDT', cost: 0.5 } }) as MyTrade;
    const position = { symbol: 'BTC/USDT:USDT', side: 'long', contracts: 1, entry_price: 100, unrealized_pnl: 3, mark_price: 103, contract_size: 1 } as Position;
    const trades = [{ id: 'p', ts_us: midnight + 10, price: 103, amount: 1, side: 'buy' }] as Trade[];
    const { f } = setup({ market: 'futures', positions: [position], fills: [fill(1, 'buy', 90), fill(2, 'sell', 100), fill(3, 'buy', 100)], trades });
    await tick();
    expect(f.accountKeys.map((k) => k.type)).toEqual(['orders', 'positions', 'myTrades']);
    expect(f.accountKeys[2]).toMatchObject({ symbol: 'BTC/USDT:USDT', since_us: midnight });
    const pnl = document.querySelector('[data-pm-pnl]')!.textContent!;
    // Realized +10, the long bought today at 100 marked at the last print 103 (+3), fees 1.5: +11.50.
    expect(pnl).toContain('+11.50');
    expect(pnl).toContain('realized +10.00');
    expect(pnl).toContain('open +3.00');
    expect(pnl).toContain('3 fills');
    expect(document.querySelector('[data-pm-scalper-bottom]')!.textContent).toContain('long 1.00entry 100open +3.00');
  });

  it('follows layout changes made in the settings while it is open', async () => {
    const f = fakeData();
    const { env } = envFor('scalper', {}, f.data, { group: { account: 'a1' } });
    render(() => <Scalper {...env} />);
    f.setBook(book);
    flush();
    expect(document.querySelector('[data-pm-pane="tape"]')).toBeNull();
    env.setConfig({ layout: { visible: { tape: true } } });
    flush();
    expect(document.querySelector('[data-pm-pane="tape"]')).not.toBeNull();
  });

  it('waits for a coherent account read and a price before it shows a total', async () => {
    const midnight = Math.floor(Date.now() / 86_400_000) * 86_400_000 * 1000;
    const buy = { id: 'f1', symbol: 'BTC/USDT:USDT', side: 'buy', amount: 1, price: 100, cost: 100, ts_us: midnight + 1, fee: null } as MyTrade;
    const position = { symbol: 'BTC/USDT:USDT', side: 'long', contracts: 1, entry_price: 100, unrealized_pnl: 0, mark_price: 100, contract_size: 1 } as Position;
    const now = Date.now() * 1000;
    // The fills read started before the position read ended: no start size yet.
    const { f } = setup({ market: 'futures', positions: [position], fills: [buy], spans: { positions: { sent: now, read: now + 1000 }, myTrades: { sent: now, read: now + 2000 } } });
    const bottom = () => document.querySelector('[data-pm-scalper-bottom]')!.textContent!;
    expect(bottom()).toContain('Reading your fills...');
    f.setReadSpans({ myTrades: { sent: now + 10_000_000, read: now + 10_001_000 } });
    flush();
    // Bought today and still held, but no print yet to value it.
    expect(document.querySelector('[data-pm-pnl]')!.textContent).toContain('open —');
    f.setTrades([{ id: 'p', ts_us: midnight + 5, price: 104, amount: 1, side: 'buy' } as Trade]);
    flush();
    expect(document.querySelector('[data-pm-pnl]')!.textContent).toContain('+4.00');
  });

  it('shows no P&L for an inverse contract', async () => {
    const f = fakeData();
    const { env } = envFor('scalper', {}, f.data, { group: { account: 'a1', market: 'futures', trading_pair: 'BTC/USD:BTC' } });
    render(() => <Scalper {...env} />);
    f.setMyTrades([{ id: 'x', symbol: 'BTC/USD:BTC', side: 'buy', amount: 1, price: 100, cost: null, ts_us: Date.now() * 1000, fee: null } as MyTrade]);
    f.setBook(book);
    flush();
    expect(document.querySelector('[data-pm-scalper-bottom]')!.textContent).toContain('P&L not counted for inverse contracts (settled in BTC)');
  });

  it('lists the prints in the tape, newest first', async () => {
    const trades = [
      { id: 'a', ts_us: 1_000_000, price: 100, amount: 0.5, side: 'buy' },
      { id: 'b', ts_us: 2_000_000, price: 99, amount: 2, side: 'sell' },
    ] as Trade[];
    setup({ trades, config: { layout: { visible: { tape: true } } } });
    await tick();
    const rows = [...document.querySelectorAll('[data-pm-print]')].map((r) => r.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('99');
    expect(rows[1]).toContain('100');
  });

  it('marks the place in the tape where prints are missing', async () => {
    const { f } = setup({ config: { layout: { visible: { tape: true } } } });
    f.setTrades(
      [
        { id: 'a', ts_us: 1_000_000, price: 100, amount: 1, side: 'buy' },
        { id: 'b', ts_us: 31_000_000, price: 99, amount: 2, side: 'sell' },
      ] as Trade[],
      [{ from_us: 1_000_000, to_us: 31_000_000 }],
    );
    flush();
    await tick();
    const rows = [...document.querySelectorAll('[data-pm-print], [data-pm-tape-gap]')].map((r) => r.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[1]).toBe('30s without data');
  });

  it('shows a Sandbox mark only for sandbox accounts, with or without the header (#505)', async () => {
    setup();
    await tick();
    expect(document.querySelector('[data-pm-sandbox]')).toBeNull();
    cleanup();

    setup({ sandbox: true });
    await tick();
    expect(document.querySelectorAll('[data-pm-sandbox]')).toHaveLength(1);
    expect(document.querySelector('[data-pm-sandbox]')?.textContent).toBe('Sandbox');
    cleanup();

    setup({ sandbox: true, config: { showHeader: false } });
    await tick();
    expect(document.querySelectorAll('[data-pm-sandbox]')).toHaveLength(1);
    expect(document.querySelector('[data-pm-sandbox]')?.textContent).toBe('Sandbox');
  });
});

describe('Scalper settings', () => {
  it('switches panes and bars in the widget config', () => {
    const f = fakeData();
    const { env, writes } = envFor('scalper', {}, f.data);
    render(() => <ScalperSettings {...env} />);
    fireEvent.click(screen.getByLabelText('Tape (key 5)'));
    expect(writes.at(-1)).toMatchObject({ layout: { visible: { tape: true } } });
    fireEvent.click(screen.getByLabelText('Bottom bar'));
    expect(writes.at(-1)).toEqual({ showBottomBar: false });
  });
});
