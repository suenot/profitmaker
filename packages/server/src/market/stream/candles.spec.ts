import { describe, expect, it } from 'vitest';
import { asTsUs, type Candle } from '@profitmaker/types/contract';
import { CandleBuilder, nextOpen, type Print } from './candles';

const MIN = 60_000_000;
const SEC = 1_000_000;
/** A whole minute. */
const T = 1_766_145_600_000_000;
const candle = (ts: number, [open, high, low, close]: [number, number, number, number], volume: number): Candle => ({ ts_us: asTsUs(ts), open, high, low, close, volume });
const at = (ts_us: number, price: number, amount = 1): Print => ({ ts_us, price, amount });

describe('nextOpen', () => {
  it('adds the length, and follows the calendar for months', () => {
    expect(nextOpen(T, '1m')).toBe(T + MIN);
    expect(nextOpen(Date.UTC(2026, 0, 1) * 1000, '1M')).toBe(Date.UTC(2026, 1, 1) * 1000);
    expect(nextOpen(Date.UTC(2026, 11, 1) * 1000, '1M')).toBe(Date.UTC(2027, 0, 1) * 1000);
  });
});

describe('CandleBuilder', () => {
  it('says nothing before the first history', () => {
    const b = new CandleBuilder('1m');
    expect(b.trades([at(T, 10)])).toEqual([]);
    expect(b.closesAt).toBeNull();
  });

  it('joins in the middle of a candle: prices are exact, volume counts only what the exchange cannot have', () => {
    const b = new CandleBuilder('1m');
    const asked = T + 30 * SEC;
    b.missedUntil(asked - 5 * SEC);
    b.trades([
      at(asked - 20 * SEC, 500), // far behind: the exchange has it
      at(asked - 1 * SEC, 12), // may or may not be in the exchange's candle
      at(asked + 1, 9, 2), // after the question: it cannot be
    ]);
    expect(b.history([candle(T - MIN, [8, 9, 7, 8], 40), candle(T, [8, 11, 8, 11], 5)], asked)).toEqual([
      candle(T - MIN, [8, 9, 7, 8], 40),
      candle(T, [8, 12, 8, 9], 7),
    ]);
    expect(b.trades([at(T + 40 * SEC, 13, 1)])).toEqual([candle(T, [8, 13, 8, 13], 8)]);
    expect(b.closesAt).toBe(T + MIN);
  });

  it('builds the next candles whole, and takes only the open from the exchange while they are open', () => {
    const b = new CandleBuilder('1m');
    b.missedUntil(T + 10 * SEC);
    b.history([candle(T, [10, 10, 10, 10], 1)], T + 10 * SEC);
    // A new minute: one trade of the old one comes late and is left to the exchange.
    expect(b.trades([at(T + MIN + 5, 20, 2), at(T + MIN - 5, 99), at(T + MIN + 6, 21, 3)])).toEqual([candle(T + MIN, [20, 21, 20, 21], 5)]);
    // The exchange opens the candle at the previous close and lags behind the trades.
    const asked = T + MIN + 3 * SEC;
    expect(b.history([candle(T, [10, 14, 9, 13], 60), candle(T + MIN, [13, 20, 13, 20], 2)], asked)).toEqual([
      candle(T, [10, 14, 9, 13], 60),
      candle(T + MIN, [13, 21, 13, 21], 5),
    ]);
  });

  it('an answer from before the minute changed updates only the closed candles', () => {
    const b = new CandleBuilder('1m');
    b.history([candle(T, [10, 10, 10, 10], 1)], T + 10 * SEC);
    b.trades([at(T + MIN + 1, 30)]);
    expect(b.history([candle(T - MIN, [1, 2, 1, 2], 3), candle(T, [10, 12, 10, 12], 9)], T + MIN - 1)).toEqual([candle(T - MIN, [1, 2, 1, 2], 3)]);
    expect(b.trades([at(T + MIN + 2, 31)])).toEqual([candle(T + MIN, [30, 31, 30, 31], 2)]);
  });

  it('starts the current candle from trades when the exchange has none for it yet', () => {
    const b = new CandleBuilder('1m');
    const asked = T + 2 * MIN + SEC;
    b.trades([at(T + 2 * MIN + 1, 40, 3)]);
    expect(b.history([candle(T, [10, 12, 10, 12], 9)], asked)).toEqual([candle(T, [10, 12, 10, 12], 9), candle(T + 2 * MIN, [40, 40, 40, 40], 3)]);
    expect(b.closesAt).toBe(T + 3 * MIN);
  });

  it('after a hole the open candle is the exchange\'s again', () => {
    const b = new CandleBuilder('1m');
    b.missedUntil(T - 10 * SEC);
    b.history([candle(T - MIN, [10, 10, 10, 10], 1)], T - 5 * SEC);
    b.trades([at(T + SEC, 20, 1)]);
    b.missedUntil(T + 20 * SEC);
    const asked = T + 21 * SEC;
    expect(b.history([candle(T - MIN, [10, 11, 10, 11], 5), candle(T, [11, 50, 11, 44], 70)], asked).at(-1)).toEqual(candle(T, [11, 50, 11, 44], 70));
  });

  it('keeps the offsets of the exchange: a week that opens on Monday', () => {
    const b = new CandleBuilder('1w');
    const monday = Date.UTC(2026, 11, 14) * 1000;
    b.history([candle(monday, [1, 1, 1, 1], 1)], monday + MIN);
    expect(b.trades([at(monday + 7 * 24 * 60 * MIN, 2)])).toEqual([candle(monday + 7 * 24 * 60 * MIN, [2, 2, 2, 2], 1)]);
  });
});
