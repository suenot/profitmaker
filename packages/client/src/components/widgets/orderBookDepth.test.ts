import { describe, expect, it } from 'vitest';
import { buildDepthSeries } from './orderBookDepth';

const l = (price: number, amount: number) => ({ price, amount });

describe('buildDepthSeries (#44)', () => {
  it('accumulates each side outwards from the best price, over a window centred on the mid', () => {
    const s = buildDepthSeries(
      [l(99, 1), l(98, 2), l(90, 5)],
      [l(101, 1), l(103, 3)],
    )!;
    expect(s.mid).toBe(100);
    // Asks reach 3 from the mid, bids 10: both are cut to 3, so 90 is out.
    expect(s.domain).toEqual([97, 103]);
    expect(s.points).toEqual([
      { price: 98, bid: 3 },
      { price: 99, bid: 1 },
      { price: 101, ask: 1 },
      { price: 103, ask: 4 },
    ]);
    expect([s.bidTotal, s.askTotal]).toEqual([3, 4]);
  });

  it('sorts unsorted input and drops empty or broken levels', () => {
    const s = buildDepthSeries([l(98, 2), l(99, 0), l(97, NaN), l(99.5, 1)], [l(100.5, 1), l(102, 1)])!;
    expect(s.points.map((p) => p.price)).toEqual([98, 99.5, 100.5, 102]);
  });

  it('shows a one-sided book over its own reach and returns null for an empty one', () => {
    const s = buildDepthSeries([], [l(10, 1), l(12, 2)])!;
    expect(s.mid).toBe(10);
    expect(s.domain).toEqual([8, 12]);
    expect(s.points).toEqual([{ price: 10, ask: 1 }, { price: 12, ask: 3 }]);
    expect(buildDepthSeries([], [])).toBeNull();
  });
});
