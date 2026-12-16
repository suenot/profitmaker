/**
 * Price grouping for the Order Book widget (#43): levels summed into buckets of
 * `tick × multiplier`, the way exchange books offer 0.01 / 0.1 / 1 / 10.
 */
import { inferTickSize } from './scalper/scalperFeed';

/** Steps offered, in ticks of the instrument. 1 means no grouping. */
export const GROUP_MULTIPLIERS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000] as const;

export interface BookLevel {
  price: number;
  amount: number;
  /** Notional, price × amount, summed per bucket from the source levels. */
  total: number;
}

/** Decimal places a step needs to print exactly (0.25 needs 2, 10 needs 0). */
export function stepDecimals(step: number): number {
  let decimals = 0;
  while (decimals < 12 && Math.abs(step * 10 ** decimals - Math.round(step * 10 ** decimals)) > 1e-8) decimals++;
  return decimals;
}

/**
 * The instrument's tick, read off the book: the smallest gap between quoted
 * prices, snapped to a power of ten. `previous` (the tick seen so far for the
 * same instrument) keeps it from growing when a thin book has wide gaps.
 */
export function bookTickSize(prices: number[], previous?: number): number {
  const finite = prices.filter((p) => Number.isFinite(p) && p > 0);
  const mid = finite.length > 0 ? finite.reduce((a, b) => a + b, 0) / finite.length : 1;
  // No usable gap yet: a step near 0.01% of the price, also a power of ten.
  const fallback = 10 ** Math.floor(Math.log10(mid * 1e-4) + 1e-9);
  const tick = inferTickSize(finite, previous ?? fallback);
  return previous !== undefined ? Math.min(previous, tick) : tick;
}

/**
 * Sum one side of the book into buckets of `step`. Bids go down to the bucket
 * floor and asks up to the bucket ceiling, so a grouped best bid never shows at
 * or above the grouped best ask, and each row's price is one you can trade at.
 * Bids come out best (highest) first, asks best (lowest) first.
 */
export function groupBookSide(levels: BookLevel[], step: number, side: 'bid' | 'ask'): BookLevel[] {
  if (!(step > 0)) return levels;
  const decimals = stepDecimals(step);
  const buckets = new Map<number, BookLevel>();
  for (const level of levels) {
    const ratio = level.price / step;
    // The epsilon absorbs float noise: 100.3 / 0.1 is 1002.9999…, which belongs to 1003.
    const key = side === 'bid' ? Math.floor(ratio + 1e-9) : Math.ceil(ratio - 1e-9);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.amount += level.amount;
      bucket.total += level.total;
    } else {
      buckets.set(key, { price: Number((key * step).toFixed(decimals)), amount: level.amount, total: level.total });
    }
  }
  const out = [...buckets.values()];
  out.sort((a, b) => (side === 'bid' ? b.price - a.price : a.price - b.price));
  return out;
}
