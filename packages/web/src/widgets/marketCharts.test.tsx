import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { FootprintBar, Trade } from '@profitmaker/types/contract';
import Footprint from './footprint/Footprint';
import Heatmap from './heatmap/Heatmap';
import { envFor, fakeData, tick } from './testing';

// jsdom has no canvas: the bodies draw nothing and say so quietly.
beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const trade = (i: number, price: number, side: 'buy' | 'sell'): Trade => ({ id: `t${i}`, ts_us: 1_700_000_000_000_000 + i * 1_000_000, price, amount: 0.01, side }) as Trade;

const TS = 1_700_000_040_000_000; // a whole minute
const fpBar = (minute: number, ...prices: number[]): FootprintBar =>
  ({ ts_us: TS + minute * 60_000_000, open: prices[0], high: Math.max(...prices), low: Math.min(...prices), close: prices.at(-1), trades: prices.length, levels: prices.map((p) => [p, 0.01, 0.02]) }) as FootprintBar;

describe('Footprint body', () => {
  it('draws the bars the server keeps and keeps its toolbar in the config', async () => {
    const f = fakeData();
    const { env, writes } = envFor('footprint', {}, f.data);
    render(() => <Footprint {...env} />);
    expect(f.keys).toEqual([{ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'footprint', timeframe: '1m' }]);
    expect(screen.getByText('Waiting for trades…')).toBeTruthy();
    const bars = [fpBar(0, 100, 100.1), fpBar(1, 101.3, 103)];
    f.setFootprint({ bars, price_step: 0.01, since_us: (TS + 5_000_000) as never, ts_precision: 'ms' });
    flush();
    await tick();
    expect(document.querySelector('[data-pm-differs="footprint-canvas"] canvas')).toBeTruthy();
    expect(document.body.textContent).toContain('2 of 12 bars · step 0.10 · trades since 22:14');
    fireEvent.click(screen.getByText('×5'));
    fireEvent.click(screen.getByText('profile'));
    fireEvent.click(screen.getByText('POC'));
    expect(writes).toEqual([{ stepMultiplier: 5 }, { mode: 'profile' }, { showPOC: false }]);
    flush();
    await tick();
    expect(document.body.textContent).toContain('step 0.50');
    // The server has had the pair for long: the bars that are missing had no trades.
    f.setFootprint({ bars, price_step: 0.01, since_us: (TS - 3_600_000_000) as never, ts_precision: 'ms' });
    flush();
    expect(document.body.textContent).toContain('2 bars · step 0.50');
    expect(document.body.textContent).not.toContain('trades since');
  });

  it('tells the seconds of bars shorter than a minute', async () => {
    const f = fakeData();
    const { env } = envFor('footprint', { timeframe: '5s' }, f.data);
    render(() => <Footprint {...env} />);
    f.setFootprint({ bars: [fpBar(0, 100, 100.1)], price_step: 0.01, since_us: (TS - 5_000_000) as never, ts_precision: 'ms' });
    flush();
    await tick();
    expect(document.body.textContent).toContain('1 of 12 bars · step 0.10 · trades since 22:13:55');
  });

  it('shows no more bars than asked for and steps by what is on screen', async () => {
    const f = fakeData();
    const { env } = envFor('footprint', { maxCandles: 2 }, f.data);
    render(() => <Footprint {...env} />);
    f.setFootprint({ bars: [fpBar(0, 50, 90), fpBar(1, 100, 100.1), fpBar(2, 101.3, 103)], price_step: 0.01, since_us: TS as never, ts_precision: 'ms' });
    flush();
    await tick();
    expect(document.body.textContent).toContain('2 bars · step 0.10');
  });

  it('says what is wrong instead of waiting when the server refuses', async () => {
    const f = fakeData();
    const { env } = envFor('footprint', {}, f.data);
    render(() => <Footprint {...env} />);
    f.setError({ code: 'NOT_SUPPORTED', message: 'Update the server to see it.' });
    flush();
    await tick();
    expect(screen.getAllByText('Update the server to see it.')).toHaveLength(1);
    expect(screen.queryByText('Waiting for trades…')).toBeNull();
  });

  it('keeps the smallest share of an imbalance as a setting', async () => {
    vi.useFakeTimers();
    const { env, writes } = envFor('footprint', {}, fakeData().data);
    render(() => <Footprint {...env} />);
    const share = screen.getByLabelText('min %') as HTMLInputElement;
    expect(share.value).toBe('3');
    for (const typed of ['0', '1,5', '250']) {
      share.value = typed;
      fireEvent.input(share);
      flush();
      vi.advanceTimersByTime(300);
      flush();
    }
    expect(writes).toEqual([{ imbalanceMinShare: 0 }, { imbalanceMinShare: 1.5 }, { imbalanceMinShare: 100 }]);
  });

  it('saves a typed number clamped, once, after the typing stops', async () => {
    vi.useFakeTimers();
    const { env, writes } = envFor('footprint', {}, fakeData().data);
    render(() => <Footprint {...env} />);
    const bars = screen.getByLabelText('bars') as HTMLInputElement;
    bars.value = '9';
    fireEvent.input(bars);
    bars.value = '99';
    fireEvent.input(bars);
    flush();
    expect(writes).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(writes).toEqual([{ maxCandles: 60 }]);
  });

  it('asks for an instrument when the group has none', () => {
    const f = fakeData();
    const { env } = envFor('footprint', {}, f.data, { instrument: false });
    render(() => <Footprint {...env} />);
    expect(screen.getByText('No instrument selected')).toBeTruthy();
    expect(f.keys).toEqual([]);
  });
});

const heatmapTape = () => Number(document.querySelector('[data-pm-heatmap]')!.getAttribute('data-pm-tape'));

describe('Heatmap body', () => {
  it('samples the book on its interval and keeps its toolbar in the config', async () => {
    vi.useFakeTimers();
    const f = fakeData();
    const { env, writes } = envFor('heatmap', {}, f.data);
    render(() => <Heatmap {...env} />);
    expect(f.keys.map((k) => k.type)).toEqual(['orderbook', 'trades']);
    expect(screen.getByText('Collecting order-book history…')).toBeTruthy();
    f.setBook({ bids: [[100, 1]], asks: [[101, 2]] });
    f.setTrades([trade(0, 100.5, 'buy')]);
    flush();
    vi.advanceTimersByTime(1000);
    flush();
    expect(document.querySelector('[data-pm-heatmap] canvas')).toBeTruthy();
    expect(document.body.textContent).toContain('2 slices');
    expect(document.querySelectorAll('[data-pm-volatile=live]')).toHaveLength(2);
    // Every tape update is kept, also when several come between two samples.
    f.setTrades([trade(1, 100.5, 'sell')]);
    flush();
    f.setTrades([trade(2, 100.6, 'buy')]);
    flush();
    expect(heatmapTape()).toBe(3);
    const every = screen.getByLabelText('Sampling interval') as HTMLSelectElement;
    every.value = '2000';
    fireEvent.change(every);
    fireEvent.click(screen.getByText('depth'));
    expect(writes).toEqual([{ sampleMs: 2000 }, { showDepth: true }]);
    await Promise.resolve();
  });
});
