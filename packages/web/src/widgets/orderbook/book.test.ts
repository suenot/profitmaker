import { describe, expect, it } from 'vitest';
import { bidShare, decimalsTick, levelsThatFit, topOf } from './book';

describe('order book helpers', () => {
  it('reads the tick off the decimals and keeps the finest one seen', () => {
    expect(decimalsTick([88408.49, 88406.72])).toBe(0.01);
    expect(decimalsTick([88400, 88410.5], 0.01)).toBe(0.01);
    expect(decimalsTick([0.000123, 0.00012])).toBe(0.000001);
    expect(decimalsTick([100, 101])).toBe(1);
    expect(decimalsTick([], 0.5)).toBe(0.5);
  });

  it('gives the top of the book in price and basis points', () => {
    expect(topOf([[100, 1]], [[100.02, 1]])).toEqual({ bid: 100, ask: 100.02, mid: expect.closeTo(100.01, 9), spread: expect.closeTo(0.02, 9), spreadBps: expect.closeTo(1.9998, 3) });
    expect(topOf([], [[1, 1]])).toBeNull();
  });

  it('fits the levels to the height and splits the size', () => {
    expect(levelsThatFit(500, 24)).toBe(9);
    expect(levelsThatFit(10, 24)).toBe(1);
    const row = (amount: number) => ({ price: 1, amount, total: amount, cumulative: amount });
    expect(bidShare({ bids: [row(3)], asks: [row(1)] })).toBe(0.75);
    expect(bidShare({ bids: [], asks: [] })).toBe(0.5);
  });
});
