import type { Candle, Market } from '@profitmaker/types/contract';
import { tzOffsetHours } from '../../lib/time';
import type { MarketInstrument } from '../env';
import type { OhlcvRow } from './indicators';

/** A candle as a chart row: [open time in ms, open, high, low, close, volume]. */
export function rowOf(c: Candle): OhlcvRow {
  return [Math.floor(c.ts_us / 1000), c.open, c.high, c.low, c.close, c.volume];
}

/** The legend name of the candles, e.g. "BTC/USDT (Binance:Spot)". */
export function seriesTitle(i: MarketInstrument): string {
  const exchange = i.exchange.charAt(0).toUpperCase() + i.exchange.slice(1);
  return `${i.symbol} (${exchange}:${marketLabel(i.market)})`;
}

function marketLabel(m: Market): string {
  return m === 'spot' ? 'Spot' : 'Futures';
}

/** How the rows changed in one sync. */
export type RowsChange =
  /** Nothing changed. */
  | { kind: 'none' }
  /** Rows from index `from` on were updated or appended; the rest is as it was. */
  | { kind: 'tail'; from: number }
  /** Older rows were added or dropped at the start, or the rows were rebuilt. */
  | { kind: 'full' };

/** Rows a sync compares from the end: a REST poll rewrites the last 10 candles. */
const TAIL_CHECK = 12;

const sameRow = (a: OhlcvRow, b: OhlcvRow) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Brings `rows` (owned by a chart, changed in place so the chart's views over
 * it stay valid) up to date with the candles, oldest first. The common cases
 * cost a few rows: the open candle changed, a new candle opened, older
 * candles were loaded or the oldest dropped. Anything else rebuilds the rows.
 */
export function syncRows(rows: OhlcvRow[], candles: readonly Candle[]): RowsChange {
  if (candles.length === 0) {
    if (rows.length === 0) return { kind: 'none' };
    rows.length = 0;
    return { kind: 'full' };
  }
  const rebuild = (): RowsChange => {
    rows.length = 0;
    for (const c of candles) rows.push(rowOf(c));
    return { kind: 'full' };
  };
  if (rows.length === 0) return rebuild();
  let head = false;
  const first = Math.floor(candles[0]!.ts_us / 1000);
  if (first < rows[0]![0]!) {
    // Older candles were loaded.
    const known = rows[0]![0]!;
    const older: OhlcvRow[] = [];
    for (const c of candles) {
      const r = rowOf(c);
      if (r[0]! >= known) break;
      older.push(r);
    }
    rows.unshift(...older);
    head = true;
  } else if (first > rows[0]![0]!) {
    // The oldest candles were dropped (the entry keeps a fixed number).
    const drop = rows.findIndex((r) => r[0]! >= first);
    rows.splice(0, drop < 0 ? rows.length : drop);
    head = true;
  }
  if (rows.length === 0 || rows.length > candles.length || rows[0]![0] !== first) return rebuild();
  const lastKnown = rows.length - 1;
  if (rows[lastKnown]![0] !== Math.floor(candles[lastKnown]!.ts_us / 1000)) return rebuild();
  let from = -1;
  for (let i = Math.max(0, rows.length - TAIL_CHECK); i < candles.length; i++) {
    const r = rowOf(candles[i]!);
    if (i < rows.length) {
      if (sameRow(rows[i]!, r)) continue;
      rows[i] = r;
    } else {
      rows.push(r);
    }
    if (from < 0) from = i;
  }
  if (head) return { kind: 'full' };
  return from < 0 ? { kind: 'none' } : { kind: 'tail', from };
}

/** Index of the first row that opens at `ms` or later (rows are oldest first). */
function firstFrom(rows: readonly OhlcvRow[], ms: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid]![0]! < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The open times (ms) of the first and the last loaded candle between two times (ms); null when none lies there. */
export function candlesBetween(rows: readonly OhlcvRow[], fromMs: number, toMs: number): [number, number] | null {
  const first = rows[firstFrom(rows, fromMs)];
  const last = rows[firstFrom(rows, toMs + 1) - 1];
  return first && last && first[0]! <= last[0]! ? [first[0]!, last[0]!] : null;
}

/** A time in ms moved into the terminal's time zone, for charts that draw UTC. */
export function zonedMs(ms: number, tz: string): number {
  return ms + tzOffsetHours(tz, new Date(ms)) * 3_600_000;
}
