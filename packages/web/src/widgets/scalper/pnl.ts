import type { MyTrade, Position } from '@profitmaker/types/contract';
import { tzOffsetHours } from '../../lib/time';

/**
 * Today's P&L from the account's own fills (React: scalperPnl), by average
 * cost, sign-aware: a fill that flips the position realizes only the part
 * that closes it. Fees count in the settlement currency only; fees paid in
 * another currency (a fee token, the base coin) are named, not added up.
 *
 * A derivatives position can be older than the day. Its size at the start
 * (`startSize`, see `openingSize`) is kept apart:
 * its entry is unknown here, so a fill that closes it realizes nothing and is
 * counted as `carried`, and a fill against the position closes what the day
 * opened first. Without this, such a fill would open a position that does
 * not exist, and later fills would realize against it.
 *
 * On spot the day starts flat: selling coins held before the day and buying
 * them back counts as a round trip (sold high, bought back low).
 */

export interface SessionPnl {
  /** Realized on fills that closed a position the day opened. */
  realized: number;
  /** Fees in the settlement currency. */
  fees: number;
  /** Currencies of fees that are not in the settlement currency. */
  otherFees: string[];
  fills: number;
  /** Fills that closed (part of) a position the day opened: the base of the win rate. */
  closes: number;
  wins: number;
  /** Fills that closed (part of) the position older than the day. */
  carried: number;
  /** What the day opened and still holds: signed size and average entry. */
  open: { size: number; entry: number };
  /** What is left of the position older than the day, signed. */
  carriedSize: number;
}

/** Midnight of today in the terminal's time zone, µs. */
export function dayStartUs(nowMs: number, tz: string): number {
  if (tz === 'local') {
    // The calendar midnight: on a daylight-saving day its offset is not now's.
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    return d.getTime() * 1000;
  }
  const offsetMs = tzOffsetHours(tz, new Date(nowMs)) * 3_600_000;
  return (Math.floor((nowMs + offsetMs) / 86_400_000) * 86_400_000 - offsetMs) * 1000;
}

/** The settlement currency of a symbol: USDT of BTC/USDT, BTC/USDT:USDT and BTC/USDT:USDT-261226. */
export function quoteOf(symbol: string): string | undefined {
  const settle = symbol.split(':')[1];
  if (settle) return settle.split('-')[0];
  return symbol.split('/')[1];
}

/** An inverse contract settles in its base currency (BTC/USD:BTC): its P&L is not price difference times size. */
export function isInverse(symbol: string): boolean {
  const base = symbol.split('/')[0];
  return symbol.includes(':') && !!base && quoteOf(symbol) === base;
}

/** The signed size of the open positions of a symbol: long positive, short negative. */
export function netSize(positions: readonly Position[], symbol: string): number {
  let n = 0;
  for (const p of positions) if (p.symbol === symbol) n += p.side === 'short' ? -p.contracts : p.contracts;
  return n;
}

const signed = (f: Pick<MyTrade, 'side' | 'amount'>) => (f.side === 'sell' ? -f.amount : f.amount);
const tiny = (v: number, scale: number) => Math.abs(v) < 1e-9 * Math.max(1, Math.abs(scale));

/** Clock difference allowed between this browser and the exchange, µs. */
export const SKEW_US = 2_000_000;

/**
 * The position size at the start of the day, from a position read and a
 * fills read that started after it: a fill well before the position read is
 * in it, one well after is not. null while that cannot be told: the fills
 * read did not start after the position read, or a fill lies near it.
 * Spans are this browser's clock, fills the exchange's (within SKEW_US).
 */
export function openingSize(
  net: number,
  positionsRead: { sent: number; read: number },
  fills: readonly MyTrade[],
  fillsRead: { sent: number },
  sinceUs: number,
): number | null {
  const lo = positionsRead.sent - SKEW_US;
  const hi = positionsRead.read + SKEW_US;
  if (fillsRead.sent < hi) return null;
  let s = net;
  for (const f of fills) {
    if (f.ts_us < sinceUs) continue;
    if (f.ts_us >= lo && f.ts_us <= hi) return null;
    if (f.ts_us < lo) s -= signed(f);
  }
  return tiny(s, net) ? 0 : s;
}

/**
 * Units of the base currency per contract, read off the fills (cost is
 * amount × price × contract size); null when no fill reports its cost.
 */
export function contractSizeOf(fills: readonly MyTrade[]): number | null {
  for (const f of fills) {
    if (f.cost && f.amount > 0 && f.price > 0) {
      const size = f.cost / (f.amount * f.price);
      return Math.abs(size - 1) < 1e-6 ? 1 : Number(size.toPrecision(6));
    }
  }
  return null;
}

export function sessionPnl(fills: readonly MyTrade[], opts: { sinceUs: number; quote?: string; startSize?: number; contractSize?: number }): SessionPnl {
  const unit = opts.contractSize ?? 1;
  const window = fills.filter((f) => f.ts_us >= opts.sinceUs && Number.isFinite(f.price) && Number.isFinite(f.amount)).sort((a, b) => a.ts_us - b.ts_us);
  const out: SessionPnl = { realized: 0, fees: 0, otherFees: [], fills: window.length, closes: 0, wins: 0, carried: 0, open: { size: 0, entry: 0 }, carriedSize: 0 };
  const other = new Set<string>();
  let carried = opts.startSize ?? 0;
  let size = 0;
  let entry = 0;
  for (const f of window) {
    if (f.fee && f.fee.cost) {
      if (!opts.quote || f.fee.currency === opts.quote) out.fees += f.fee.cost;
      else other.add(f.fee.currency);
    }
    const delta = signed(f);
    if (!delta) continue;
    const total = carried + size;
    if (total === 0 || Math.sign(total) === Math.sign(delta)) {
      // Opening or adding: the day's average entry moves, nothing is realized.
      const next = size + delta;
      entry = size === 0 ? f.price : (entry * Math.abs(size) + f.price * Math.abs(delta)) / Math.abs(next);
      size = next;
      continue;
    }
    // Reducing: what the day opened closes first, then the older position;
    // anything beyond both opens a new position at this fill's price.
    let left = Math.abs(delta);
    if (size !== 0) {
      const closing = Math.min(left, Math.abs(size));
      const gain = (f.price - entry) * closing * unit * Math.sign(size);
      out.realized += gain;
      out.closes++;
      if (gain > 0) out.wins++;
      size -= Math.sign(size) * closing;
      left -= closing;
      if (tiny(size, closing)) {
        size = 0;
        entry = 0;
      }
    }
    if (left > 1e-12 && carried !== 0) {
      const closing = Math.min(left, Math.abs(carried));
      carried -= Math.sign(carried) * closing;
      left -= closing;
      out.carried++;
      if (tiny(carried, closing)) carried = 0;
    }
    if (left > 1e-12) {
      size = Math.sign(delta) * left;
      entry = f.price;
    }
  }
  out.otherFees = [...other].sort();
  out.open = { size, entry };
  out.carriedSize = carried;
  return out;
}

/** Open P&L of what the day opened, at `price`. */
export const openPnl = (open: SessionPnl['open'], price: number, contractSize = 1): number => (open.size ? (price - open.entry) * open.size * contractSize : 0);

/**
 * Open P&L of a position: the exchange's figure, else from the mark and entry
 * prices (linear contracts of a known size only); null when neither says.
 */
export function unrealizedOf(p: Position | null | undefined): number | null {
  if (!p) return null;
  if (p.unrealized_pnl !== null && Number.isFinite(p.unrealized_pnl)) return p.unrealized_pnl;
  if (isInverse(p.symbol) || p.mark_price === null || p.entry_price === null || p.contract_size === null || !p.contracts) return null;
  return (p.mark_price - p.entry_price) * p.contracts * p.contract_size * (p.side === 'short' ? -1 : 1);
}
