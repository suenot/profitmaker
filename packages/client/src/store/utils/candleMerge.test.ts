import { describe, expect, it } from 'vitest';
import type { Candle } from '@profitmaker/types';
import { mergeCandleUpdate } from './candleMerge';

const c = (timestamp: number, close = timestamp): Candle =>
  ({ timestamp, open: close, high: close, low: close, close, volume: 1 }) as Candle;
const series = (...times: number[]) => Object.freeze(times.map((t) => Object.freeze(c(t))));
const times = (candles: readonly Candle[]) => candles.map((candle) => candle.timestamp);

describe('mergeCandleUpdate (#86)', () => {
  it('takes the first snapshot as is', () => {
    const snapshot = [c(1), c(2)];
    const merge = mergeCandleUpdate([], snapshot);
    expect(merge.candles).toBe(snapshot);
    expect(merge.eventType).toBe('initial_load');
    expect(merge.eventData).toEqual({ totalCandles: 2, newCandles: snapshot });
  });

  it('replaces the open candle in place of order, keeping the rest by reference', () => {
    const existing = series(1, 2, 3);
    const merge = mergeCandleUpdate(existing, [c(3, 30)]);
    expect(times(merge.candles)).toEqual([1, 2, 3]);
    expect(merge.candles[2].close).toBe(30);
    expect(merge.candles[0]).toBe(existing[0]);
    expect(merge.eventType).toBe('update_last_candle');
    expect(merge.eventData).toEqual({ lastCandle: c(3, 30), totalCandles: 3 });
  });

  it('appends new candles and reports the open candle update with them', () => {
    const merge = mergeCandleUpdate(series(1, 2, 3), [c(3, 30), c(4), c(5)]);
    expect(times(merge.candles)).toEqual([1, 2, 3, 4, 5]);
    expect(merge.candles[2].close).toBe(30);
    expect(merge.eventType).toBe('new_candles');
    expect(merge.eventData).toEqual({
      newCandlesCount: 2, newCandles: [c(4), c(5)], totalCandles: 5, lastCandle: c(3, 30),
    });
  });

  it('merges backfill and unordered updates by timestamp, last write wins', () => {
    const merge = mergeCandleUpdate(series(2, 4, 6), [c(7), c(3), c(4, 40), c(1), c(7, 70)]);
    expect(times(merge.candles)).toEqual([1, 2, 3, 4, 6, 7]);
    expect(merge.candles.find((candle) => candle.timestamp === 4)?.close).toBe(40);
    expect(merge.candles.at(-1)?.close).toBe(70);
    expect(merge.eventType).toBe('new_candles');
  });

  it('stores history-only changes without a live event', () => {
    const merge = mergeCandleUpdate(series(2, 3), [c(1)]);
    expect(times(merge.candles)).toEqual([1, 2, 3]);
    expect(merge.eventType).toBeNull();
  });

  it('leaves the series untouched on an empty update', () => {
    const existing = series(1, 2);
    const merge = mergeCandleUpdate(existing, []);
    expect(merge.candles).toBe(existing);
    expect(merge.eventType).toBeNull();
  });

  it('gives the same series as the full merge for stream-shaped updates', () => {
    let fast: readonly Candle[] = series(...Array.from({ length: 50 }, (_, i) => i));
    let full = [...fast];
    for (let tick = 0; tick < 200; tick++) {
      const last = fast[fast.length - 1].timestamp;
      const update = tick % 5 === 0 ? [c(last, tick), c(last + 1)] : [c(last, tick)];
      fast = mergeCandleUpdate(fast, update).candles;
      const byTime = new Map(full.map((candle) => [candle.timestamp, candle]));
      for (const candle of update) byTime.set(candle.timestamp, candle);
      full = [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
    }
    expect(fast).toEqual(full);
  });
});
