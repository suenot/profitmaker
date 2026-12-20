import { describe, expect, it } from 'vitest';
import {
  bollinger, ema, emaValues, indicatorsIn, macd, pricePrecision, refreshIndicators, rsi, sma, withIndicators,
  type NvPane, type OhlcvRow,
} from './indicators';

/** Rows with the given closes, one minute apart; open, high, low and volume do not matter here. */
const rows = (closes: number[]): OhlcvRow[] => closes.map((c, i) => [i * 60_000, c, c, c, c, 1]);
const values = (series: number[][], index = 1) => series.map((p) => p[index]);

describe('indicators', () => {
  it('SMA starts after its warmup and averages the close', () => {
    const out = sma(rows([1, 2, 3, 4, 5]), 3);
    expect(out.map((p) => p[0])).toEqual([120_000, 180_000, 240_000]);
    expect(values(out)).toEqual([2, 3, 4]);
    expect(sma(rows([1, 2]), 3)).toEqual([]);
  });

  it('EMA is seeded with the SMA, then weighs the latest close by 2 / (n + 1)', () => {
    expect(values(ema(rows([1, 2, 3, 4, 7]), 3))).toEqual([2, 3, 5]);
    const aligned = emaValues([1, 2, 3], 2);
    expect(Number.isNaN(aligned[0])).toBe(true);
    expect(aligned.slice(1)).toEqual([1.5, 2.5]);
  });

  it('Bollinger bands sit mult population deviations around the SMA', () => {
    const [t, upper, mid, lower] = bollinger(rows([1, 2, 3]), 3, 2)[0]!;
    const dev = 2 * Math.sqrt(2 / 3);
    expect(t).toBe(120_000);
    expect(mid).toBe(2);
    expect(upper).toBeCloseTo(2 + dev, 12);
    expect(lower).toBeCloseTo(2 - dev, 12);
  });

  it('RSI uses Wilder smoothing', () => {
    // Changes +1, -1, +1, +1: averages 0.5/0.5, then 0.75/0.25, then 0.875/0.125.
    expect(values(rsi(rows([1, 2, 1, 2, 3]), 2))).toEqual([50, 75, 87.5]);
    expect(values(rsi(rows([1, 2, 3, 4]), 2))).toEqual([100, 100]);
    expect(values(rsi(rows([5, 5, 5]), 2))).toEqual([50]);
    expect(rsi(rows([1, 2]), 2)).toEqual([]);
  });

  it('MACD gives [t, histogram, macd, signal] once the signal line exists', () => {
    const closes = [1, 2, 4, 3, 5, 8];
    const out = macd(rows(closes), 2, 3, 2);
    const fast = emaValues(closes, 2);
    const slow = emaValues(closes, 3);
    const line = [2, 3, 4, 5].map((i) => fast[i]! - slow[i]!);
    const signal = emaValues(line, 2);
    expect(out).toHaveLength(3);
    out.forEach(([t, hist, value, sig], k) => {
      expect(t).toBe((k + 3) * 60_000);
      expect(value).toBeCloseTo(line[k + 1]!, 12);
      expect(sig).toBeCloseTo(signal[k + 1]!, 12);
      expect(hist).toBeCloseTo(value! - sig!, 12);
    });
  });
});

describe('NightVision panes', () => {
  const candles = rows(Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 3) * 5));
  const base = (): NvPane[] => [
    { overlays: [{ name: 'BTC/USDT', type: 'Candles', data: candles, main: true }] },
    { overlays: [{ name: 'Volume', type: 'Volume', data: candles.map((r) => [r[0]!, r[5]!]) }] },
  ];

  it('puts price indicators on the candles and the rest in their own panes', () => {
    const panes = withIndicators(base(), candles, ['rsi', 'sma', 'bb']);
    expect(panes.map((p) => p.overlays.map((o) => o.type))).toEqual([
      ['Candles', 'Spline', 'Band'],
      ['Volume'],
      ['Range'],
    ]);
    expect(panes[0]!.overlays[0]!.main).toBe(true);
    expect(indicatorsIn(panes)).toEqual(['sma', 'bb', 'rsi']);
  });

  it('gives indicator scales the price decimals, not float noise', () => {
    expect(pricePrecision(rows([122.5, 122.99, 87123]))).toBe(2);
    expect(pricePrecision(rows([0.00001234, 1e-7]))).toBe(8);
    expect(pricePrecision(rows([100, 101]))).toBe(0);
    const priced = rows(Array.from({ length: 60 }, (_, i) => 1.25 + (i % 3) * 0.25));
    const panes = withIndicators(base(), priced, ['sma', 'rsi', 'macd']);
    const precisions = panes.flatMap((p) => p.overlays).filter((o) => o.settings?.indicator).map((o) => o.settings?.precision);
    expect(precisions).toEqual([2, 2, 4]);
  });

  it('switching indicators off removes their overlays and panes', () => {
    const on = withIndicators(base(), candles, ['sma', 'macd']);
    const off = withIndicators(on, candles, ['ema']);
    expect(off.map((p) => p.overlays.map((o) => o.name))).toEqual([['BTC/USDT', 'EMA 50'], ['Volume']]);
    expect(withIndicators(off, candles, [])).toHaveLength(2);
  });

  it('refreshes indicator data in place after a tick', () => {
    const live = candles.map((r) => [...r]);
    const panes = withIndicators(base(), live, ['sma', 'rsi']);
    const smaData = panes[0]!.overlays[1]!.data;
    live.push([60 * 60_000, 0, 0, 0, 200, 1]);
    expect(refreshIndicators(panes, live)).toBe(true);
    expect(panes[0]!.overlays[1]!.data).toBe(smaData);
    expect(smaData).toEqual(sma(live, 20));
    expect(panes[2]!.overlays[0]!.data).toEqual(rsi(live, 14));
    expect(refreshIndicators(base(), live)).toBe(false);
  });
});
