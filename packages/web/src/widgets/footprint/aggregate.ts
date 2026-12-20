import type { Trade } from '@profitmaker/types/contract';

/**
 * Trade tape into footprint candles (React: footprintAggregator). A footprint
 * buckets trades twice: by time into candles and by price into levels, and the
 * aggressor side picks the column: a buy lifts the ask, so it counts as ask
 * volume. Times are µs.
 */

export interface FootprintLevel {
  price: number;
  /** Sell-aggressor volume. */
  bid: number;
  /** Buy-aggressor volume. */
  ask: number;
}

export interface FootprintCandle {
  time_us: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Levels by price, low to high. */
  levels: FootprintLevel[];
}

/** Rounds to a 1/2/5 × 10^n step so price ladders land on readable numbers. */
export function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const norm = raw / base;
  const factor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return factor * base;
}

/** The price step that gives about `targetRows` rows across the traded range; 0 without trades. */
export function autoPriceStep(trades: readonly Trade[], targetRows = 36): number {
  let min = Infinity;
  let max = -Infinity;
  for (const t of trades) {
    if (!Number.isFinite(t.price)) continue;
    if (t.price < min) min = t.price;
    if (t.price > max) max = t.price;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return 0;
  const range = max - min;
  // One price for the whole tape: a step of 0.05% of it (React took at least 0.0005, which turned a sub-cent price into 0).
  if (range <= 0) return max > 0 ? niceStep(max * 0.0005) : 1;
  return niceStep(range / targetRows);
}

/** Decimals of the price ladder for a step. */
export function stepDecimals(step: number): number {
  if (!step) return 2;
  if (step >= 10) return 0;
  if (step >= 1) return 1;
  return Math.min(8, Math.max(2, Math.ceil(-Math.log10(step))));
}

/** The newest `maxCandles` candles of `timeframeUs` with levels `priceStep` apart. */
export function buildFootprintCandles(trades: readonly Trade[], timeframeUs: number, priceStep: number, maxCandles: number): FootprintCandle[] {
  if (!trades.length || !(priceStep > 0) || !(timeframeUs > 0)) return [];
  const buckets = new Map<number, { levels: Map<number, FootprintLevel>; open: number; close: number; high: number; low: number }>();
  const ordered = [...trades].sort((a, b) => a.ts_us - b.ts_us);
  for (const t of ordered) {
    if (!Number.isFinite(t.price) || !Number.isFinite(t.amount)) continue;
    const time = Math.floor(t.ts_us / timeframeUs) * timeframeUs;
    const price = Math.round(t.price / priceStep) * priceStep;
    let bucket = buckets.get(time);
    if (!bucket) {
      bucket = { levels: new Map(), open: t.price, close: t.price, high: t.price, low: t.price };
      buckets.set(time, bucket);
    }
    bucket.close = t.price;
    bucket.high = Math.max(bucket.high, t.price);
    bucket.low = Math.min(bucket.low, t.price);
    let level = bucket.levels.get(price);
    if (!level) {
      level = { price, bid: 0, ask: 0 };
      bucket.levels.set(price, level);
    }
    if (t.side === 'sell') level.bid += t.amount;
    else level.ask += t.amount;
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-maxCandles)
    .map(([time_us, b]) => ({ time_us, open: b.open, close: b.close, high: b.high, low: b.low, levels: [...b.levels.values()].sort((x, y) => x.price - y.price) }));
}

/**
 * A volume in a footprint cell: whole numbers from 100, two decimals from 1,
 * two significant digits below 1, K/M/B from a thousand. The React chart
 * printed every volume with no decimals, so a crypto tape read 0 everywhere.
 */
export function formatVolume(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(2)}K`;
  if (a >= 100) return v.toFixed(0);
  if (a >= 1) return String(Number(v.toFixed(2)));
  return String(Number(v.toPrecision(2)));
}
