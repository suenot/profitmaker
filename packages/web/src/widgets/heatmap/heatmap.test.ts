import { describe, expect, it } from 'vitest';
import type { Trade } from '@profitmaker/types/contract';
import { HEATMAP_DEFAULTS, readHeatmapConfig, sampleLabel } from './config';
import { sideRamp } from './draw';
import { MAX_SLICES, MAX_TRADES, foldTrades, heatmapDecimals, pushSlice, sliceOf } from './history';

const trade = (id: string, ts_us: number, price: number, side: 'buy' | 'sell' = 'buy'): Trade => ({ id, ts_us, price, amount: 1, side }) as Trade;

describe('heatmap history', () => {
  it('takes the top 40 levels of each side and the mid', () => {
    const bids = Array.from({ length: 50 }, (_, i) => [100 - i, 1] as [number, number]);
    const asks = Array.from({ length: 50 }, (_, i) => [101 + i, 2] as [number, number]);
    const s = sliceOf({ bids, asks }, 7)!;
    expect(s.mid).toBe(100.5);
    expect(s.time_us).toBe(7);
    expect(s.levels.filter((l) => l.side === 'bid')).toHaveLength(40);
    expect(s.levels.filter((l) => l.side === 'ask')).toHaveLength(40);
    expect(sliceOf({ bids, asks: [] }, 7)).toBeNull();
  });

  it('keeps at most MAX_SLICES slices', () => {
    let slices = [] as ReturnType<typeof pushSlice>;
    for (let i = 0; i < MAX_SLICES + 5; i++) slices = pushSlice(slices, { time_us: i, mid: 1, levels: [] });
    expect(slices).toHaveLength(MAX_SLICES);
    expect(slices[0]!.time_us).toBe(5);
  });

  it('folds only new prints, oldest first, and forgets what it trims', () => {
    const seen = new Set<string>();
    const first = foldTrades([], seen, [trade('b', 2, 10), trade('a', 1, 11, 'sell')])!;
    expect(first.tape.map((t) => [t.key, t.side])).toEqual([
      ['a', 'sell'],
      ['b', 'buy'],
    ]);
    expect(foldTrades(first.tape, first.seen, [trade('a', 1, 11), trade('b', 2, 10)])).toBeNull();
    const many = Array.from({ length: MAX_TRADES + 10 }, (_, i) => trade(`x${i}`, 10 + i, 1));
    const big = foldTrades(first.tape, first.seen, many)!;
    expect(big.tape).toHaveLength(MAX_TRADES);
    expect(big.seen.size).toBe(MAX_TRADES);
    expect(big.seen.has('a')).toBe(false);
  });

  it('labels prices by the size of the mid', () => {
    expect(heatmapDecimals(88_000)).toBe(1);
    expect(heatmapDecimals(3.5)).toBe(2);
    expect(heatmapDecimals(0.0004)).toBe(6);
    expect(heatmapDecimals(0)).toBe(2);
  });
});

describe('heatmap settings and colors', () => {
  it('reads the saved settings over the defaults', () => {
    expect(readHeatmapConfig(null)).toEqual(HEATMAP_DEFAULTS);
    expect(readHeatmapConfig({ sampleMs: 1000, colorScale: 'heat', showDepth: true, showTrades: 'no' })).toEqual({ ...HEATMAP_DEFAULTS, sampleMs: 1000, colorScale: 'heat', showDepth: true });
    expect(readHeatmapConfig({ sampleMs: 300 }).sampleMs).toBe(500);
    expect(sampleLabel(250)).toBe('250ms');
    expect(sampleLabel(2000)).toBe('2s');
  });

  it('builds a side ramp around the price color: dark, the color, near white', () => {
    const ramp = sideRamp([228, 66, 76]);
    expect(ramp[1]).toEqual([0.55, [228, 66, 76]]);
    expect(ramp[0]![1].every((v) => v < 50)).toBe(true);
    expect(ramp[2]![1][0]).toBeGreaterThan(228);
  });
});
