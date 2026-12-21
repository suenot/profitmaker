import { describe, expect, it } from 'vitest';
import type { Trade } from '@profitmaker/types/contract';
import { PrintWindow } from '../dom/ladder';
import { clusterSummary, formatShort, clusterCandles, printRow, rowAt, rowSpan, rowTop, tapeRows, tickCandles, yOf, type AxisView } from './model';

const print = (i: number, price: number, amount: number, side: 'buy' | 'sell', ts_us = i * 1_000_000): Trade =>
  ({ id: `t${i}`, price, amount, side, ts_us }) as Trade;

describe('Scalper axis', () => {
  const v: AxisView = { center: 1000, step: 0.1, rowHeight: 20 };

  it('centres the middle row on the pane and finds the row under a point', () => {
    expect(rowTop(v, 200, 1000)).toBe(90);
    expect(rowTop(v, 200, 1001)).toBe(70);
    for (const y of [90, 99, 109.9]) expect(rowAt(v, 200, y)).toBe(1000);
    expect(rowAt(v, 200, 89.9)).toBe(1001);
    expect(rowAt(v, 200, 110)).toBe(999);
    // A price on the grid sits in the middle of its row.
    expect(yOf(v, 200, 100)).toBeCloseTo(100);
    expect(yOf(v, 200, 100.05)).toBeCloseTo(90);
    expect(rowSpan(v, 200)).toEqual({ top: 1006, bottom: 994 });
  });

  it('puts a print on the row of the side its taker hit', () => {
    expect(printRow({ side: 'buy', price: 100.05 }, 0.1)).toBe(1001);
    expect(printRow({ side: 'sell', price: 100.05 }, 0.1)).toBe(1000);
    // Float noise does not move a price on the grid off its row.
    expect(printRow({ side: 'buy', price: 100.3 }, 0.1)).toBe(1003);
  });
});

describe('cluster candles', () => {
  it('sums taker buys and sells per row of the newest candles that have prints', () => {
    const prints = [print(1, 100, 1, 'buy', 1_000_000), print(2, 100.05, 2, 'sell', 2_000_000), print(3, 100.05, 3, 'buy', 6_000_000), print(4, 101, 1, 'sell', 16_000_000)];
    const { candles, maxCell } = clusterCandles(prints, 5_000_000, 0.1, 2);
    expect(candles.map((c) => c.time_us)).toEqual([5_000_000, 15_000_000]);
    expect([...candles[0]!.cells]).toEqual([[1001, { buy: 3, sell: 0 }]]);
    expect(maxCell).toBe(3);
    const all = clusterCandles(prints, 5_000_000, 0.1, 10).candles;
    expect([...all[0]!.cells]).toEqual([
      [1000, { buy: 1, sell: 2 }],
    ]);
  });
});

describe('tick candles', () => {
  it('cuts candles at fixed places in the stream, so a new print only grows the last one', () => {
    const w = new PrintWindow(Infinity, 7);
    const feed = Array.from({ length: 9 }, (_, i) => print(i, 100 + i, 1, i % 2 ? 'sell' : 'buy'));
    const first = w.ingest(feed.slice(0, 5));
    const a = tickCandles(first, w.firstIndex, 3, 10);
    expect(a.map((c) => [c.open, c.close, c.count])).toEqual([[100, 102, 3], [103, 104, 2]]);
    const next = w.ingest(feed);
    // Seven kept of nine: prints 2 to 8. The cut candle of prints 0 to 2 is left out.
    expect(w.firstIndex).toBe(2);
    const b = tickCandles(next, w.firstIndex, 3, 10);
    expect(b.map((c) => [c.open, c.close, c.count])).toEqual([[103, 105, 3], [106, 108, 3]]);
    expect(b[0]!.vwap).toBeCloseTo(104);
    expect(b[0]).toMatchObject({ high: 105, low: 103, buy: 1, sell: 2, volume: 3 });
    expect(tickCandles(next, w.firstIndex, 3, 1).map((c) => c.open)).toEqual([106]);
  });
});

describe('tape rows', () => {
  it('lists the newest prints first, sums the fills of one taker order and hides small ones', () => {
    const prints = [print(1, 100, 0.5, 'buy', 10), print(2, 100, 0.25, 'buy', 20), print(3, 100, 0.25, 'buy', 20), print(4, 99, 2, 'sell', 30)];
    expect(tapeRows(prints, 0, 10).map((r) => [r.trade.id, r.amount])).toEqual([['t4', 2], ['t3', 0.5], ['t1', 0.5]]);
    expect(tapeRows(prints, 1, 10).map((r) => r.trade.id)).toEqual(['t4']);
    expect(tapeRows(prints, 0, 2).map((r) => r.trade.id)).toEqual(['t4', 't3']);
  });
});

describe('cluster summary and short numbers', () => {
  it('sums a candle and finds its biggest cell', () => {
    const cells = new Map([
      [10, { buy: 3, sell: 1 }],
      [11, { buy: 0, sell: 7 }],
      [12, { buy: 2, sell: 2 }],
    ]);
    expect(clusterSummary({ time_us: 0, cells })).toEqual({ volume: 15, delta: -5, poc: 11, max: 7 });
    expect(clusterSummary({ time_us: 0, cells: new Map() })).toEqual({ volume: 0, delta: 0, poc: null, max: 0 });
  });

  it('writes numbers in three or four characters', () => {
    expect([142_000, 25_100, 2_200, 1_700_000, 426.9, 31.12, 540, 0.00822, 0, -3_400].map(formatShort)).toEqual(['142K', '25.1K', '2.2K', '1.7M', '426.9', '31.1', '540', '0.0082', '0', '-3.4K']);
  });
});
