import { describe, expect, it } from 'vitest';
import { asTsUs, type Trade } from '@profitmaker/types/contract';
import { FootprintTape, MAX_CELLS, type FootprintMarks } from './footprintTape';
import { T } from './testing';

const SEC = 1_000_000;
let id = 0;
/** A trade `at` seconds after T, which is the start of a five-minute bar. */
const t = (at: number, price: number, amount: number, side: Trade['side'] = 'buy', name = `t${++id}`): Trade => ({
  id: name,
  ts_us: asTsUs(T + Math.round(at * SEC)),
  price,
  amount,
  side,
});

describe('FootprintTape', () => {
  it('adds up bid and ask per level, and takes a trade once', () => {
    const tape = new FootprintTape();
    tape.add([t(0, 88_000.1, 0.1, 'sell'), t(1, 88_000.1, 0.2, 'sell'), t(2, 88_000.1, 0.5), t(3, 88_000.24, 1, 'buy', 'same')]);
    expect(tape.add([t(3, 88_000.24, 1, 'buy', 'same')]).added).toEqual([]);
    expect(tape.priceStep('5s')).toBe(0.1);
    expect(tape.bars('5s')).toEqual([
      { ts_us: T, open: 88_000.1, high: 88_000.24, low: 88_000.1, close: 88_000.24, trades: 4, levels: [[88_000.1, 0.3, 0.5], [88_000.2, 0, 1]] },
    ]);
  });

  it('orders a bar by the time of its trades, not by their arrival', () => {
    const tape = new FootprintTape();
    tape.add([t(20, 102, 1), t(40, 101, 1)]);
    tape.add([t(5, 100, 1), t(30, 99, 1)]);
    expect(tape.bars('1m')).toMatchObject([{ open: 100, high: 102, low: 99, close: 101, trades: 4 }]);
    expect(tape.sinceUs('1m')).toBe(T + 5 * SEC);
  });

  it('serves every timeframe, on coarser levels from a minute up', () => {
    const tape = new FootprintTape();
    tape.add([t(1, 88_000.1, 1), t(16, 88_000.4, 1), t(61, 88_001.2, 1), t(130, 88_002, 1)]);
    expect(tape.bars('15s').map((b) => (b.ts_us - T) / SEC)).toEqual([0, 15, 60, 120]);
    expect(tape.priceStep('1m')).toBe(1);
    expect(tape.bars('1m').map((b) => b.levels)).toEqual([[[88_000, 0, 2]], [[88_001, 0, 1]], [[88_002, 0, 1]]]);
    expect(tape.bars('5m')).toMatchObject([{ ts_us: T, trades: 4 }]);
    expect(tape.bars('1m', 2)).toHaveLength(2);
  });

  it('keeps sixty bars of every timeframe and says from when on', () => {
    const tape = new FootprintTape();
    for (let i = 0; i <= 6 * 60; i++) tape.add([t(i * 60, 100, 1)]);
    const end = 6 * 3600;
    expect(tape.bars('5m')).toHaveLength(60);
    expect(tape.bars('1m')).toHaveLength(60);
    expect(tape.sinceUs('5m')).toBe(T + (end - 61 * 300) * SEC);
    expect(tape.sinceUs('30s')).toBe(T + (end - 61 * 30) * SEC);
    // Too old by now: it changes nothing.
    const before = tape.bars('5m');
    tape.add([t(0, 50, 1)]);
    expect(tape.bars('5m')).toEqual(before);
  });

  it('drops the oldest slices when the levels are too many', () => {
    const tape = new FootprintTape();
    const levels = MAX_CELLS / 4;
    for (let m = 0; m < 6; m++) tape.add(Array.from({ length: levels }, (_, i) => t(m * 60 + i / 1000, 50_000 + i, 1)));
    const bars = tape.bars('1m');
    expect(bars).toHaveLength(4);
    expect(bars.reduce((n, b) => n + b.levels.length, 0)).toBeLessThanOrEqual(MAX_CELLS);
    expect(tape.sinceUs('1m')).toBe(T + 120 * SEC);
  });

  it('chooses the levels again when the price has gone far', () => {
    const tape = new FootprintTape();
    tape.add([t(0, 2, 1)]);
    expect(tape.priceStep('5s')).toBe(0.00001);
    expect(tape.add([t(1, 20, 1)]).regridded).toBe(false);
    expect(tape.add([t(2, 40, 1)]).regridded).toBe(true);
    expect(tape.priceStep('5s')).toBe(0.0001);
    expect(tape.bars('5s')[0]!.levels).toEqual([[2, 0, 1], [20, 0, 1], [40, 0, 1]]);
  });

  it('reports changed levels with their totals', () => {
    const tape = new FootprintTape();
    tape.add([t(0, 100, 1), t(1, 101, 1), t(61, 101, 1)]);
    const marks: FootprintMarks = new Map();
    const { added } = tape.add([t(62, 101, 2, 'sell'), t(63, 102, 1)]);
    tape.mark('1m', marks, added);
    expect(tape.changes('1m', marks)).toEqual([
      { ts_us: T + 60 * SEC, open: 101, high: 102, low: 101, close: 102, trades: 3, levels: [[101, 2, 1], [102, 0, 1]] },
    ]);
  });
});
