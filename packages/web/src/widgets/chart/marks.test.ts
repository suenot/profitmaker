import { describe, expect, it } from 'vitest';
import type { Candle } from '@profitmaker/types/contract';
import { candleAt, clusterMarks } from './marks';

const MIN_US = 60_000_000;
const T0 = 1_766_000_000_000_000;
const candle = (i: number): Candle => ({ ts_us: (T0 + i * MIN_US) as Candle['ts_us'], open: 1, high: 1, low: 1, close: 1, volume: 1 });
const candles = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => candle(from + k));
/** A mark this many minutes after T0. */
const mark = (min: number) => ({ id: `m${min}`, ts_us: T0 + min * MIN_US });

describe('candleAt', () => {
  it('finds the candle a moment falls in', () => {
    const c = candles(0, 5);
    expect(candleAt(c, T0)).toBe(0);
    expect(candleAt(c, T0 + 1)).toBe(0);
    expect(candleAt(c, T0 + MIN_US - 1)).toBe(0);
    expect(candleAt(c, T0 + MIN_US)).toBe(1);
    expect(candleAt(c, T0 + 4.5 * MIN_US)).toBe(4);
  });

  it('leaves out what is before the first candle or after the last', () => {
    const c = candles(0, 5);
    expect(candleAt(c, T0 - 1)).toBe(-1);
    expect(candleAt(c, T0 + 5 * MIN_US)).toBe(-1);
    expect(candleAt([], T0)).toBe(-1);
    expect(candleAt([candle(0)], T0)).toBe(-1);
  });

  it('gives a moment in a gap to the candle before it', () => {
    expect(candleAt([candle(0), candle(1), candle(9), candle(10)], T0 + 5 * MIN_US)).toBe(1);
  });
});

describe('clusterMarks', () => {
  it('puts the marks of one candle together, newest first', () => {
    const out = clusterMarks(candles(0, 10), [mark(7.8), mark(7.2), mark(3)], 1);
    expect(out.map((c) => [c.from, c.to, c.marks.map((m) => m.id)])).toEqual([
      [7, 7, ['m7.8', 'm7.2']],
      [3, 3, ['m3']],
    ]);
  });

  it('joins candles closer than the gap, counted from the newest', () => {
    const out = clusterMarks(candles(0, 20), [mark(15), mark(14), mark(12), mark(11), mark(3)], 4);
    expect(out.map((c) => [c.from, c.to, c.marks.length])).toEqual([
      [12, 15, 3],
      [11, 11, 1],
      [3, 3, 1],
    ]);
  });

  it('keeps its clusters when older candles load', () => {
    const marks = [mark(15), mark(13), mark(12), mark(4)];
    const keys = (from: number) => clusterMarks(candles(from, 20), marks, 3).map((c) => [c.key, c.marks.length]);
    expect(keys(-50)).toEqual(keys(0));
  });
});
