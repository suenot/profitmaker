import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { Candle } from '@profitmaker/types/contract';
import Chart from './chart/Chart';
import ChartSettings from './chart/ChartSettings';
import type { ChartEngineProps } from './chart/engine';
import { CHART_DEFAULTS } from './chart/config';
import { envFor, fakeData, tick } from './testing';

// The engines draw on canvas, which jsdom has not: stand-ins show what they get.
const engine = (name: string) => (p: ChartEngineProps) => (
  <div
    data-testid="engine"
    data-engine={name}
    data-title={p.title}
    data-tz={p.tz}
    data-count={String(p.candles().length)}
    data-indicators={p.indicators().join()}
    onClick={() => p.onNeedEarlier()}
  />
);
vi.mock('./chart/NightVisionChart', () => ({ default: engine('nightvision') }));
vi.mock('./chart/LightweightChart', () => ({ default: engine('lightweight') }));

afterEach(cleanup);

const candle = (i: number): Candle => ({ ts_us: (1_766_000_000_000_000 + i * 60_000_000) as Candle['ts_us'], open: 1, high: 2, low: 1, close: 2, volume: 1 });

async function settle() {
  for (let i = 0; i < 4; i++) {
    flush();
    await tick();
  }
}

describe('Chart body', () => {
  it('draws the group instrument on NightVision with the saved timeframe and indicators', async () => {
    const f = fakeData();
    const { env } = envFor('chart', { timeframe: '15m', indicators: ['rsi'] }, f.data);
    f.setCandles([candle(0), candle(1)]);
    render(() => <Chart {...env} />);
    await settle();
    expect(f.keys).toEqual([{ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'candles', timeframe: '15m' }]);
    const e = screen.getByTestId('engine');
    expect(e.dataset).toMatchObject({ engine: 'nightvision', title: 'BTC/USDT (Binance:Spot)', tz: 'utc', count: '2', indicators: 'rsi' });
    expect(screen.queryByText('Loading chart data...')).toBeNull();
  });

  it('covers the chart until candles arrive', async () => {
    const f = fakeData();
    const { env } = envFor('chart', {}, f.data);
    render(() => <Chart {...env} />);
    await settle();
    expect(screen.getByText('Loading chart data...')).toBeTruthy();
    f.setCandles([candle(0)]);
    await settle();
    expect(screen.queryByText('Loading chart data...')).toBeNull();
    expect(screen.getByTestId('engine').dataset.count).toBe('1');
  });

  it('stays covered while the open candle of the stream waits for the history', async () => {
    const f = fakeData();
    const { env } = envFor('chart', {}, f.data);
    render(() => <Chart {...env} />);
    f.setCandles([candle(1)], true);
    await settle();
    expect(screen.getByText('Loading chart data...')).toBeTruthy();
    f.setCandles([candle(0), candle(1)]);
    await settle();
    expect(screen.queryByText('Loading chart data...')).toBeNull();
    // A market with one candle so far is not loading.
    f.setCandles([candle(1)]);
    await settle();
    expect(screen.queryByText('Loading chart data...')).toBeNull();
  });

  it('tells a guest to sign in when the history is refused, and draws it after the sign-in', async () => {
    const f = fakeData();
    const { env } = envFor('chart', {}, f.data);
    const [signedIn, setSignedIn] = createSignal(false);
    env.portfolio = { ...env.portfolio, signedIn };
    render(() => <Chart {...env} />);
    // The stream gives a guest the open candle, and soon the next one.
    f.setCandles([candle(1), candle(2)]);
    f.setHistoryError({ code: 'UNAUTHORIZED', message: 'Access token required' });
    await settle();
    expect(screen.getByText('Sign in to view the chart')).toBeTruthy();
    expect(screen.queryByText('Loading chart data...')).toBeNull();
    setSignedIn(true);
    f.setHistoryError(null);
    f.setCandles([candle(2)], true);
    await settle();
    expect(screen.queryByText('Not signed in')).toBeNull();
    expect(screen.getByText('Loading chart data...')).toBeTruthy();
    f.setCandles([candle(0), candle(1), candle(2)]);
    await settle();
    expect(screen.queryByText('Loading chart data...')).toBeNull();
    expect(screen.getByTestId('engine').dataset.count).toBe('3');
  });

  it('says why the history was refused to somebody signed in', async () => {
    const f = fakeData();
    const { env } = envFor('chart', {}, f.data);
    render(() => <Chart {...env} />);
    f.setHistoryError({ code: 'NOT_SUPPORTED', message: 'No candles for this market.' });
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('No candles for this market.');
    expect(screen.queryByText('Loading chart data...')).toBeNull();
  });

  it('saves the timeframe picked in the corner and moves to its candles', async () => {
    const f = fakeData();
    const { env, writes } = envFor('chart', {}, f.data);
    render(() => <Chart {...env} />);
    await settle();
    const select = screen.getByLabelText('Timeframe') as HTMLSelectElement;
    expect(select.value).toBe('1h');
    select.value = '4h';
    fireEvent.change(select);
    await settle();
    expect(writes).toEqual([{ timeframe: '4h' }]);
    expect(f.keys.map((k) => k.timeframe)).toEqual(['1h', '4h']);
    expect(f.released).toEqual(['binance:spot:BTC/USDT:candles:1h']);
  });

  it('mounts Lightweight Charts when the config names it', async () => {
    const f = fakeData();
    const { env } = envFor('chart', { engine: 'lightweight' }, f.data);
    f.setCandles([candle(0)]);
    render(() => <Chart {...env} />);
    await settle();
    expect(screen.getByTestId('engine').dataset.engine).toBe('lightweight');
  });

  it('asks the data client for older candles when the engine reaches the oldest one', async () => {
    const f = fakeData();
    const { env } = envFor('chart', {}, f.data);
    f.setCandles([candle(0)]);
    render(() => <Chart {...env} />);
    await settle();
    fireEvent.click(screen.getByTestId('engine'));
    expect(f.earlierCalls()).toBe(1);
  });

  it('asks for an instrument when the group has none', async () => {
    const f = fakeData();
    const { env } = envFor('chart', {}, f.data, { instrument: false });
    render(() => <Chart {...env} />);
    await settle();
    expect(screen.getByText('No instrument selected')).toBeTruthy();
    expect(f.keys).toEqual([]);
  });
});

describe('Chart settings', () => {
  it('saves indicators in catalog order, the engine and the defaults', async () => {
    const f = fakeData();
    const { env, writes } = envFor('chart', {}, f.data);
    render(() => <ChartSettings {...env} />);
    await settle();
    fireEvent.click(screen.getByRole('switch', { name: 'RSI 14' }));
    await settle();
    fireEvent.click(screen.getByRole('switch', { name: 'SMA 20' }));
    await settle();
    const engineSelect = screen.getByLabelText('Engine') as HTMLSelectElement;
    engineSelect.selectedIndex = 1;
    fireEvent.change(engineSelect);
    await settle();
    fireEvent.click(screen.getByText('Reset to Default'));
    expect(writes).toEqual([{ indicators: ['rsi'] }, { indicators: ['sma', 'rsi'] }, { engine: 'lightweight' }, { ...CHART_DEFAULTS }]);
  });
});
