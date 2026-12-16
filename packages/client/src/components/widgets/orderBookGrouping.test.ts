import { describe, expect, it } from 'vitest';
import { bookTickSize, groupBookSide, stepDecimals, type BookLevel } from './orderBookGrouping';

const lvl = (price: number, amount: number): BookLevel => ({ price, amount, total: price * amount });

describe('stepDecimals (#43)', () => {
  it('counts the decimals a step needs', () => {
    expect([stepDecimals(10), stepDecimals(1), stepDecimals(0.5), stepDecimals(0.25), stepDecimals(0.001)]).toEqual([0, 0, 1, 2, 3]);
  });
});

describe('bookTickSize (#43)', () => {
  it('reads the tick from the smallest gap and never grows it for the same instrument', () => {
    expect(bookTickSize([100.01, 100.02, 100.05, 99.99])).toBe(0.01);
    expect(bookTickSize([100, 101, 105], 0.01)).toBe(0.01);
  });
  it('falls back to about 0.01% of the price when there is no gap', () => {
    expect(bookTickSize([60000])).toBe(1);
  });
});

describe('groupBookSide (#43)', () => {
  it('floors bids into buckets, best first, summing size and notional', () => {
    const out = groupBookSide([lvl(100.07, 1), lvl(100.02, 2), lvl(99.95, 4)], 0.1, 'bid');
    expect(out.map((l) => [l.price, l.amount])).toEqual([[100, 3], [99.9, 4]]);
    expect(out[0].total).toBeCloseTo(100.07 + 200.04, 9);
  });

  it('rounds asks up so the grouped book does not cross', () => {
    const bids = groupBookSide([lvl(100.04, 1)], 0.1, 'bid');
    const asks = groupBookSide([lvl(100.05, 1), lvl(100.1, 2), lvl(100.3, 1)], 0.1, 'ask');
    expect(asks.map((l) => [l.price, l.amount])).toEqual([[100.1, 3], [100.3, 1]]);
    expect(asks[0].price).toBeGreaterThan(bids[0].price);
  });

  it('keeps a level exactly on a bucket edge in that bucket despite float noise', () => {
    expect(groupBookSide([lvl(100.3, 1)], 0.1, 'bid')[0].price).toBe(100.3);
    expect(groupBookSide([lvl(100.3, 1)], 0.1, 'ask')[0].price).toBe(100.3);
  });

  it('returns the side unchanged for a non-positive step', () => {
    const side = [lvl(1, 1)];
    expect(groupBookSide(side, 0, 'bid')).toBe(side);
  });
});
