import type { FootprintBar } from '@profitmaker/types/contract';

/**
 * Footprint bars of the server into candles for the canvas (React:
 * footprintAggregator, which built them from the trade tape in the page). The
 * server adds trades up on a fine price grid; here the levels are put together
 * into rows of a readable step. Times are µs.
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

/** Rows the automatic step aims for across the bars on screen. */
const TARGET_ROWS = 36;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** The largest 1, 2, 2.5 or 5 × 10^n that divides `units`: the step an exchange would quote in. */
function niceDivisor(units: number): number {
  let best = 1;
  for (let base = 1; base <= units; base *= 10)
    for (const m of [1, 2, 2.5, 5]) {
      const s = m * base;
      if (Number.isInteger(s) && s > best && units % s === 0) best = s;
    }
  return best;
}

/**
 * The price step that gives about 36 rows across the bars; 0 without trades.
 * It is a whole number of the server's levels (`levelStep`) and of the
 * exchange's own price steps: rows finer than those stay empty between two
 * prices that can trade, and a cell then has no diagonal neighbor to be
 * compared with.
 */
export function autoPriceStep(bars: readonly FootprintBar[], levelStep: number | null): number {
  if (!levelStep || !(levelStep > 0)) return 0;
  let min = Infinity;
  let max = -Infinity;
  let common = 0;
  for (const bar of bars)
    for (const [price] of bar.levels) {
      const at = Math.round(price / levelStep);
      if (at < min) min = at;
      if (at > max) max = at;
      if (common !== 1) common = gcd(at, common);
    }
  if (min === Infinity) return 0;
  // One price says nothing about the step it came from.
  if (min === max) return levelStep;
  const tick = niceDivisor(common);
  let step = Math.max(1, niceStep((max - min) / TARGET_ROWS));
  if (step <= tick) return tick * levelStep;
  while (step % tick !== 0) step = niceStep(step * 1.01);
  return step * levelStep;
}

/** Decimals of the price ladder for a step. */
export function stepDecimals(step: number): number {
  if (!step) return 2;
  if (step >= 10) return 0;
  if (step >= 1) return 1;
  return Math.min(8, Math.max(2, Math.ceil(-Math.log10(step))));
}

/** The bars with their levels put together into rows `step` apart. */
export function buildFootprintCandles(bars: readonly FootprintBar[], step: number): FootprintCandle[] {
  if (!(step > 0)) return [];
  return bars.map((bar) => {
    const rows = new Map<number, FootprintLevel>();
    for (const [price, bid, ask] of bar.levels) {
      const at = Math.round(price / step);
      const row = rows.get(at);
      if (row) {
        row.bid += bid;
        row.ask += ask;
      } else rows.set(at, { price: at * step, bid, ask });
    }
    return { time_us: bar.ts_us, open: bar.open, high: bar.high, low: bar.low, close: bar.close, levels: [...rows.values()].sort((a, b) => a.price - b.price) };
  });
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
