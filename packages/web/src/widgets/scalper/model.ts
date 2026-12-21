import type { Trade } from '@profitmaker/types/contract';
import { askIndex, bidIndex } from '../dom/ladder';

/**
 * The Scalper's shared price axis and what its panes draw on it. Rows are
 * integer indexes (price = index × step), as on the DOM Ladder: every pane
 * puts row k at the same height, so a wall in the book lines up with the
 * cluster that traded into it, and a click always means a price on the grid.
 */

/** The row in the middle of every pane, the price step and the row height. */
export interface AxisView {
  center: number;
  step: number;
  rowHeight: number;
}

/** Top edge (px) of row k in a pane `height` px tall; the middle row is centred on the pane. */
export const rowTop = (v: AxisView, height: number, k: number): number => height / 2 - v.rowHeight / 2 - (k - v.center) * v.rowHeight;

/** The row under a point `y` px from the top. */
export const rowAt = (v: AxisView, height: number, y: number): number => v.center - Math.floor((y - (height / 2 - v.rowHeight / 2)) / v.rowHeight);

/** The height of a price: the middle of its row for a price on the grid, in between for one off it (wicks, averages). */
export const yOf = (v: AxisView, height: number, price: number): number => height / 2 - (price / v.step - v.center) * v.rowHeight;

/** The rows a pane shows, with one spare at each edge. */
export function rowSpan(v: AxisView, height: number): { top: number; bottom: number } {
  const half = Math.ceil(height / 2 / v.rowHeight) + 1;
  return { top: v.center + half, bottom: v.center - half };
}

/** The row of a print: a taker buy lifted an ask (the row ceiling), a taker sell hit a bid (the floor), as on the ladder. */
export const printRow = (t: Pick<Trade, 'side' | 'price'>, step: number): number => (t.side === 'buy' ? askIndex(t.price, step) : bidIndex(t.price, step));

// ---- clusters ------------------------------------------------------------------

export interface ClusterCell {
  /** Taker-buy volume. */
  buy: number;
  /** Taker-sell volume. */
  sell: number;
}

export interface ClusterCandle {
  time_us: number;
  /** Volume per row index. */
  cells: Map<number, ClusterCell>;
}

/**
 * The newest `max` candles of `frameUs` that have prints, each with the
 * volume of every row. `prints` are oldest first; only the prints of those
 * candles are read.
 */
export function clusterCandles(prints: readonly Trade[], frameUs: number, step: number, max: number): { candles: ClusterCandle[]; maxCell: number } {
  if (!(frameUs > 0) || !(step > 0) || !(max > 0)) return { candles: [], maxCell: 0 };
  const out: ClusterCandle[] = [];
  let maxCell = 0;
  for (let i = prints.length - 1; i >= 0; i--) {
    const t = prints[i]!;
    if (!Number.isFinite(t.price) || !Number.isFinite(t.amount)) continue;
    const time = Math.floor(t.ts_us / frameUs) * frameUs;
    let c = out[out.length - 1];
    if (!c || c.time_us !== time) {
      if (out.length === max) break;
      c = { time_us: time, cells: new Map() };
      out.push(c);
    }
    const k = printRow(t, step);
    let cell = c.cells.get(k);
    if (!cell) {
      cell = { buy: 0, sell: 0 };
      c.cells.set(k, cell);
    }
    if (t.side === 'buy') cell.buy += t.amount;
    else cell.sell += t.amount;
    maxCell = Math.max(maxCell, cell.buy + cell.sell);
  }
  return { candles: out.reverse(), maxCell };
}

/** A candle's totals: volume, delta (taker buys minus taker sells) and its biggest cell (the point of control). */
export interface ClusterSummary {
  volume: number;
  delta: number;
  /** Row of the biggest cell; null for an empty candle. */
  poc: number | null;
  /** Volume of that cell. */
  max: number;
}

export function clusterSummary(c: ClusterCandle): ClusterSummary {
  let volume = 0;
  let delta = 0;
  let poc: number | null = null;
  let max = 0;
  for (const [k, cell] of c.cells) {
    const total = cell.buy + cell.sell;
    volume += total;
    delta += cell.buy - cell.sell;
    if (total > max) {
      max = total;
      poc = k;
    }
  }
  return { volume, delta, poc, max };
}

/**
 * A number in three or four characters, for dense rows: 142K, 25.1K, 1.7M,
 * 426.9, 31.1, 0.0082. The sign stays.
 */
export function formatShort(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a === 0) return '0';
  const unit = (div: number, suffix: string) => {
    const x = v / div;
    return `${Math.abs(x) >= 100 ? x.toFixed(0) : Number(x.toFixed(1))}${suffix}`;
  };
  if (a >= 1e9) return unit(1e9, 'B');
  if (a >= 1e6) return unit(1e6, 'M');
  if (a >= 1e3) return unit(1e3, 'K');
  if (a >= 1) return String(Number(v.toFixed(1)));
  return String(Number(v.toPrecision(2)));
}

// ---- tick candles --------------------------------------------------------------

export interface TickCandle {
  /** Time of the last print. */
  ts_us: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Volume-weighted average price. */
  vwap: number;
  volume: number;
  buy: number;
  sell: number;
  count: number;
}

/**
 * Candles of `perCandle` prints each, the newest `max` of them. Candles are
 * cut at fixed places in the stream (`firstIndex` is the stream position of
 * `prints[0]`), so a new print adds to the last candle instead of shifting
 * every candle by one; a first candle cut short by the window is left out,
 * the last one grows until it is full.
 */
export function tickCandles(prints: readonly Trade[], firstIndex: number, perCandle: number, max: number): TickCandle[] {
  if (!(perCandle > 0) || !(max > 0) || prints.length === 0) return [];
  const end = firstIndex + prints.length;
  const firstWhole = Math.ceil(firstIndex / perCandle) * perCandle;
  const lastStart = Math.floor((end - 1) / perCandle) * perCandle;
  const from = Math.max(firstWhole, lastStart - (max - 1) * perCandle);
  const out: TickCandle[] = [];
  for (let s = from; s < end; s += perCandle) {
    let c: TickCandle | null = null;
    let notional = 0;
    for (let i = s; i < Math.min(s + perCandle, end); i++) {
      const t = prints[i - firstIndex]!;
      if (!Number.isFinite(t.price) || !Number.isFinite(t.amount)) continue;
      if (!c) c = { ts_us: t.ts_us, open: t.price, high: t.price, low: t.price, close: t.price, vwap: t.price, volume: 0, buy: 0, sell: 0, count: 0 };
      c.ts_us = t.ts_us;
      c.close = t.price;
      c.high = Math.max(c.high, t.price);
      c.low = Math.min(c.low, t.price);
      c.volume += t.amount;
      notional += t.amount * t.price;
      if (t.side === 'buy') c.buy += t.amount;
      else c.sell += t.amount;
      c.count++;
    }
    if (!c) continue;
    if (c.volume > 0) c.vwap = notional / c.volume;
    out.push(c);
  }
  return out;
}

// ---- tape ----------------------------------------------------------------------

export interface TapeRow {
  /** The newest print of the row (its id, time, side, price and the source's time precision). */
  trade: Trade;
  /** Summed size. */
  amount: number;
}

/**
 * The newest prints for the tape, newest first, at least `minSize` each.
 * Prints of one taker order (same time, side and price) are summed into one
 * row, as the exchange split them by maker.
 */
export function tapeRows(prints: readonly Trade[], minSize: number, max: number): TapeRow[] {
  const out: TapeRow[] = [];
  let last: TapeRow | null = null;
  for (let i = prints.length - 1; i >= 0; i--) {
    const t = prints[i]!;
    if (last && last.trade.ts_us === t.ts_us && last.trade.side === t.side && last.trade.price === t.price) {
      last.amount += t.amount;
      continue;
    }
    if (last && last.amount >= minSize) {
      out.push(last);
      if (out.length === max) return out;
    }
    last = { trade: t, amount: t.amount };
  }
  if (last && last.amount >= minSize && out.length < max) out.push(last);
  return out;
}
