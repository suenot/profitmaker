import { vi, afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { Trade } from '@profitmaker/types/contract';
import OrderBook from './orderbook/OrderBook';
import { OrderBookHeaderActions } from './orderbook/HeaderActions';
import { envFor, fakeData, tick } from './testing';
import { createPicks } from '../state/picks';
import Trades from './trades/Trades';

afterEach(cleanup);

describe('OrderBook body', () => {
  it('subscribes to the group instrument and draws both sides with the spread', async () => {
    const f = fakeData();
    const { env } = envFor('orderbook', {}, f.data);
    render(() => <OrderBook {...env} />);
    expect(f.keys).toEqual([{ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'orderbook' }]);
    expect(screen.getByText('Waiting for data...')).toBeTruthy();
    f.setBook({ bids: [[100, 1], [99.99, 2]], asks: [[100.01, 0.5], [100.02, 1]] });
    flush();
    await tick();
    expect(document.querySelector('[data-pm-book-mid]')!.textContent).toBe('100.005spread 0.01 · 1.00 bps');
    expect(document.querySelector('[data-pm-book-imbalance]')!.textContent).toBe('B 67%33% S');
    const asks = [...document.querySelectorAll('[data-pm-book-side=ask] .pm-book-price')].map((e) => e.textContent);
    expect(asks).toEqual(['100.02', '100.01']);
    const bids = [...document.querySelectorAll('[data-pm-book-side=bid] [data-pm-book-row]')].map((e) => e.textContent);
    expect(bids).toEqual(['100.001.00001.0000', '99.992.00003.0000']);
  });

  it('takes the tick and lot from market.info, and a click sends the price to the group', async () => {
    const f = fakeData();
    const query = vi.fn(async () => ({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT', active: true, contract: false, price_step: 0.01, amount_step: 0.00001 }));
    const picks = createPicks();
    const got: unknown[] = [];
    picks.on('g-red', (p) => got.push(p));
    const { env } = envFor('orderbook', {}, f.data, { bus: { query } as never, group: { id: 'g-red', color: '#ef4444' }, picks });
    render(() => <OrderBook {...env} />);
    f.setBook({ bids: [[88379.4, 0.0048]], asks: [[88390.8, 0.0072]] });
    flush();
    for (let i = 0; i < 3; i++) await tick();
    flush();
    expect(query).toHaveBeenCalledWith('market.info', { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' });
    const select = screen.getByLabelText('Price grouping') as HTMLSelectElement;
    expect([...select.options].slice(0, 2).map((o) => o.textContent)).toEqual(['0.01', '0.02']);
    const ask = document.querySelector('[data-pm-book-side=ask] [data-pm-book-row]')!;
    expect(ask.textContent).toBe('88,390.800.007200.00720');
    fireEvent.click(ask);
    expect(got).toEqual([{ price: 88390.8, side: 'ask', instrument: '["binance","spot","BTC/USDT"]' }]);
    (ask as HTMLElement).focus();
    fireEvent.keyDown(ask, { key: 'Enter' });
    expect(got).toHaveLength(2);
    // Grouped by 1000 ticks (10.00), the mid keeps the raw tick's precision.
    const select2 = screen.getByLabelText('Price grouping') as HTMLSelectElement;
    select2.value = '1000';
    fireEvent.change(select2);
    flush();
    await tick();
    expect(document.querySelector('[data-pm-book-mid]')!.textContent).toContain('88,385.10spread 11.40');
  });

  it('groups by the instrument tick from the header select and saves it in the config', async () => {
    const f = fakeData();
    const { env, writes } = envFor('orderbook', {}, f.data);
    render(() => <OrderBook {...env} />);
    f.setBook({ bids: [[100.07, 1], [100.02, 2]], asks: [[100.11, 1], [100.19, 1]] });
    flush();
    await tick();
    const select = screen.getByLabelText('Price grouping') as HTMLSelectElement;
    expect([...select.options].slice(0, 3).map((o) => o.textContent)).toEqual(['0.01', '0.02', '0.05']);
    select.value = '10';
    fireEvent.change(select);
    flush();
    await tick();
    expect(writes).toEqual([{ groupMultiplier: 10 }]);
    const bids = [...document.querySelectorAll('[data-pm-book-side=bid] .pm-book-price')].map((e) => e.textContent);
    expect(bids).toEqual(['100.0']);
  });

  it('switches to the depth chart from the header and releases the book on unmount', async () => {
    const f = fakeData();
    const { env, writes } = envFor('orderbook', {}, f.data);
    const view = render(() => (
      <>
        <OrderBookHeaderActions {...env} />
        <OrderBook {...env} />
      </>
    ));
    f.setBook({ bids: [[99, 1]], asks: [[101, 1]] });
    flush();
    await tick();
    fireEvent.click(document.querySelector('[data-pm-part=view-depth]')!);
    flush();
    await tick();
    expect(writes).toEqual([{ view: 'depth' }]);
    expect(document.querySelector('[data-pm-depth]')).toBeTruthy();
    expect(document.querySelector('[data-pm-part=view-depth]')!.getAttribute('aria-pressed')).toBe('true');
    view.unmount();
    expect(f.released).toEqual(['binance:spot:BTC/USDT:orderbook']);
  });

  it('asks for an instrument when the group has none', () => {
    const f = fakeData();
    const { env } = envFor('orderbook', {}, f.data, { instrument: false });
    render(() => <OrderBook {...env} />);
    expect(screen.getByText('No instrument selected')).toBeTruthy();
    expect(f.keys).toEqual([]);
  });
});

describe('Trades body', () => {
  it('shows newest first with times in the terminal zone and sizes with their digits', async () => {
    const f = fakeData();
    const { env } = envFor('trades', {}, f.data);
    render(() => <Trades {...env} />);
    expect(screen.getByText('No trades available')).toBeTruthy();
    const at = Date.UTC(2026, 11, 18, 11, 59, 56, 123) * 1000;
    f.setTrades([
      { id: 'a', ts_us: (at - 2_000_000) as Trade['ts_us'], price: 88392.27, amount: 0.0042, side: 'sell' },
      { id: 'b', ts_us: at as Trade['ts_us'], price: 88393.88, amount: 0.04, side: 'buy' },
    ]);
    flush();
    await tick();
    const rows = [...document.querySelectorAll('.pm-tape-row')].map((r) => [...r.children].map((c) => c.textContent));
    expect(rows).toEqual([
      ['11:59:56.123', '88,393.88', '0.04', '3,535.76'],
      ['11:59:54.123', '88,392.27', '0.0042', '371.25'],
    ]);
    expect(rows[0] && document.querySelector('.pm-tape-row .pm-up-text')).toBeTruthy();
  });

  it('applies the saved filters and shows the statistics', async () => {
    const f = fakeData();
    const { env } = envFor('trades', { filters: { side: 'buy' }, showStats: true }, f.data);
    render(() => <Trades {...env} />);
    f.setTrades([
      { id: 'a', ts_us: 1 as Trade['ts_us'], price: 10, amount: 1, side: 'sell' },
      { id: 'b', ts_us: 2 as Trade['ts_us'], price: 11, amount: 2, side: 'buy' },
    ]);
    flush();
    await tick();
    expect(document.querySelectorAll('.pm-tape-row')).toHaveLength(1);
    const stats = document.querySelector('[data-pm-trades-stats]')!.textContent;
    expect(stats).toContain('Buys:1');
    expect(stats).toContain('Sells:0');
  });

  it('marks the place where prints are missing, on a tape in time order only', async () => {
    const f = fakeData();
    const { env } = envFor('trades', { showStats: true }, f.data);
    render(() => <Trades {...env} />);
    const print = (id: string, s: number): Trade => ({ id, ts_us: (s * 1_000_000) as Trade['ts_us'], price: 10 + s, amount: 1, side: 'buy' });
    const tops = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].map((e) => e.closest<HTMLElement>('[style*="translateY"]')!.style.transform);
    f.setTrades([print('a', 1), print('b', 2), print('c', 14)], [{ from_us: 2_000_000, to_us: 14_000_000 }]);
    flush();
    await tick();
    const mark = document.querySelector('[data-pm-tape-gap]')!;
    expect(mark.textContent).toBe('12s without data');
    expect(tops('[data-pm-tape-gap]')).toEqual(['translateY(20px)']);
    expect(tops('.pm-tape-row')).toEqual(['translateY(0px)', 'translateY(40px)', 'translateY(60px)']);
    expect(document.querySelector('[data-pm-trades-stats]')!.textContent).toContain('Buys:3');
    env.setConfig({ sortBy: 'price' });
    flush();
    await tick();
    expect(document.querySelector('[data-pm-tape-gap]')).toBeNull();
    expect(document.querySelectorAll('.pm-tape-row')).toHaveLength(3);
  });

});
