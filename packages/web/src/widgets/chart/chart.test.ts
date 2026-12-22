import { describe, expect, it } from 'vitest';
import type { Candle } from '@profitmaker/types/contract';
import { timeframeUs } from '../../data/structures';
import { CHART_DEFAULTS, readChartConfig, toggleIndicator } from './config';
import { flush } from 'solid-js';
import { themeVersion, withAlpha } from './palette';
import { candlesBetween, rowOf, seriesTitle, syncRows } from './series';

const MIN_US = 60_000_000;
const T0 = 1_766_000_000_000_000;
const candle = (i: number, close = 100 + i): Candle => ({ ts_us: (T0 + i * MIN_US) as Candle['ts_us'], open: 100, high: 110, low: 90, close, volume: 1 });
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => candle(from + k));

describe('chart config', () => {
  it('reads the defaults and drops foreign values', () => {
    expect(readChartConfig(undefined)).toEqual(CHART_DEFAULTS);
    expect(readChartConfig({ timeframe: '7m', engine: 'tv', indicators: 'sma' })).toEqual(CHART_DEFAULTS);
    expect(readChartConfig({ timeframe: '15m', engine: 'lightweight', indicators: ['rsi', 'nope', 'sma', 'rsi'] })).toEqual({
      timeframe: '15m',
      engine: 'lightweight',
      indicators: ['sma', 'rsi'],
      news: false,
    });
    expect(readChartConfig({ news: true }).news).toBe(true);
    expect(readChartConfig({ news: 'yes' }).news).toBe(false);
  });

  it('switches one indicator and keeps catalog order', () => {
    expect(toggleIndicator(['rsi'], 'sma', true)).toEqual(['sma', 'rsi']);
    expect(toggleIndicator(['sma', 'rsi'], 'sma', false)).toEqual(['rsi']);
  });
});

describe('chart rows', () => {
  it('names the series like the React legend', () => {
    expect(seriesTitle({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' })).toBe('BTC/USDT (Binance:Spot)');
    expect(seriesTitle({ exchange: 'bybit', market: 'futures', symbol: 'BTC/USDT:USDT' })).toBe('BTC/USDT:USDT (Bybit:Futures)');
  });

  it('builds the rows in ms on the first sync', () => {
    const rows: number[][] = [];
    expect(syncRows(rows, range(0, 3))).toEqual({ kind: 'full' });
    expect(rows).toEqual(range(0, 3).map(rowOf));
    expect(rows[0]![0]).toBe(T0 / 1000);
  });

  it('updates the open candle and appends new ones in place', () => {
    const rows: number[][] = [];
    syncRows(rows, range(0, 3));
    const same = rows;
    expect(syncRows(rows, range(0, 3))).toEqual({ kind: 'none' });
    expect(syncRows(rows, [...range(0, 2), candle(2, 999)])).toEqual({ kind: 'tail', from: 2 });
    expect(rows[2]![4]).toBe(999);
    expect(syncRows(rows, [...range(0, 2), candle(2, 999), candle(3)])).toEqual({ kind: 'tail', from: 3 });
    expect(rows).toBe(same);
    expect(rows).toHaveLength(4);
  });

  it('adds older candles at the start and drops the ones the source let go', () => {
    const rows: number[][] = [];
    syncRows(rows, range(0, 3));
    expect(syncRows(rows, range(-2, 3))).toEqual({ kind: 'full' });
    expect(rows.map((r) => r[0])).toEqual(range(-2, 3).map((c) => c.ts_us / 1000));
    expect(syncRows(rows, range(0, 4))).toEqual({ kind: 'full' });
    expect(rows.map((r) => r[0])).toEqual(range(0, 4).map((c) => c.ts_us / 1000));
  });

  it('rebuilds when the candles do not line up with the rows', () => {
    const rows: number[][] = [];
    syncRows(rows, range(0, 5));
    const gap = [candle(0), candle(2), candle(3)];
    expect(syncRows(rows, gap)).toEqual({ kind: 'full' });
    expect(rows).toEqual(gap.map(rowOf));
    expect(syncRows(rows, [])).toEqual({ kind: 'full' });
    expect(rows).toEqual([]);
  });
});

describe('candles in view', () => {
  const rows = [10, 20, 30, 40].map((t) => [t, 1, 1, 1, 1, 1] as [number, number, number, number, number, number]);

  it('names the first and the last candle between two times', () => {
    expect(candlesBetween(rows, 15, 35)).toEqual([20, 30]);
    expect(candlesBetween(rows, 20, 30)).toEqual([20, 30]);
    // The view may reach past both ends of the candles.
    expect(candlesBetween(rows, -100, 900)).toEqual([10, 40]);
  });

  it('is null when no candle is in view', () => {
    expect(candlesBetween(rows, 21, 29)).toBeNull();
    expect(candlesBetween(rows, 41, 90)).toBeNull();
    expect(candlesBetween(rows, 1, 9)).toBeNull();
    expect(candlesBetween([], 0, 100)).toBeNull();
  });
});

describe('chart helpers', () => {
  it('adds an alpha byte to hex colors only', () => {
    expect(withAlpha('#26a69a', 0.5)).toBe('#26a69a80');
    expect(withAlpha('rgb(1, 2, 3)', 0.5)).toBe('rgb(1, 2, 3)');
  });

  it('moves the theme version only when a color attribute of <html> changes', async () => {
    const root = document.documentElement;
    const start = themeVersion();
    const settle = async () => {
      await new Promise((r) => setTimeout(r, 0));
      flush();
    };
    root.dataset.radius = 'round';
    await settle();
    expect(themeVersion()).toBe(start);
    root.dataset.price = 'inverted';
    await settle();
    expect(themeVersion()).toBe(start + 1);
    root.dataset.price = 'inverted';
    await settle();
    expect(themeVersion()).toBe(start + 1);
    delete root.dataset.price;
    delete root.dataset.radius;
    await settle();
    expect(themeVersion()).toBe(start + 2);
  });

  it('knows the length of a candle in µs', () => {
    expect(timeframeUs('1m')).toBe(MIN_US);
    expect(timeframeUs('4h')).toBe(240 * MIN_US);
    expect(timeframeUs('1M')).toBe(30 * 24 * 60 * MIN_US);
  });
});
