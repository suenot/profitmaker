import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { Trade } from '@profitmaker/types/contract';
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

describe('Footprint body', () => {
  it('builds candles from the trade tape and keeps its toolbar in the config', async () => {
    const f = fakeData();
    const { env, writes } = envFor('footprint', {}, f.data);
    render(() => <Footprint {...env} />);
    expect(f.keys).toEqual([{ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'trades' }]);
    expect(screen.getByText('Waiting for trades…')).toBeTruthy();
    f.setTrades([trade(0, 100, 'buy'), trade(1, 101, 'sell'), trade(90, 103, 'buy')]);
    flush();
    await tick();
    expect(document.querySelector('[data-pm-differs="footprint-canvas"] canvas')).toBeTruthy();
    expect(document.body.textContent).toContain('2 bars · step 0.10 · built from the live tape (3 trades buffered)');
    fireEvent.click(screen.getByText('×5'));
    fireEvent.click(screen.getByText('profile'));
    fireEvent.click(screen.getByText('POC'));
    expect(writes).toEqual([{ stepMultiplier: 5 }, { mode: 'profile' }, { showPOC: false }]);
    flush();
    await tick();
    expect(document.body.textContent).toContain('step 0.50');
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
