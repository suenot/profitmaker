import type { MyTrade, Position } from '@profitmaker/types/contract';
import { tzOffsetHours } from '../../lib/time';

/**
 * Session P&L from the account's own fills (React: scalperPnl). Average cost,
 * sign-aware: a fill that flips the position realizes only the part that
 * closes it. Fees count in the quote currency only; fees paid in another
 * currency (a fee token, the base coin) are named, not added up.
 *
 * A derivatives position can be older than the session. Its size at the
 * start is given (`startSize`, from the open position less the session's
 * fills); its entry is unknown, so a fill that closes it realizes nothing
 * here and is counted as `carried`. Without this, such a fill would open a
 * position that does not exist, and later fills would realize against it.
 */

export interface SessionPnl {
  /** Realized on fills that closed a position opened in the session. */
  realized: number;
  /** Fees in the quote currency. */
  fees: number;
  /** Currencies of fees that are not in the quote currency. */
  otherFees: string[];
  fills: number;
  /** Fills that closed (part of) a session position: the base of the win rate. */
  closes: number;
  wins: number;
  /** Fills that closed (part of) a position older than the session. */
  carried: number;
}

/** Midnight of today in the terminal's time zone, µs. */
export function dayStartUs(nowMs: number, tz: string): number {
  const offsetMs = tzOffsetHours(tz, new Date(nowMs)) * 3_600_000;
  return (Math.floor((nowMs + offsetMs) / 86_400_000) * 86_400_000 - offsetMs) * 1000;
}

/** The quote (or settle) currency of a symbol: USDT of BTC/USDT and BTC/USDT:USDT. */
export function quoteOf(symbol: string): string | undefined {
  const settle = symbol.split(':')[1];
  if (settle) return settle;
  return symbol.split('/')[1];
}

/** The signed size of the open positions of a symbol: long positive, short negative. */
export function netSize(positions: readonly Position[], symbol: string): number {
  let n = 0;
  for (const p of positions) if (p.symbol === symbol) n += p.side === 'short' ? -p.contracts : p.contracts;
  return n;
}

const signed = (f: Pick<MyTrade, 'side' | 'amount'>) => (f.side === 'sell' ? -f.amount : f.amount);

/** The position size before the session: the current one less what the session's fills added. */
export function startSize(current: number, fills: readonly MyTrade[], sinceUs: number): number {
  let s = current;
  for (const f of fills) if (f.ts_us >= sinceUs) s -= signed(f);
  return Math.abs(s) < 1e-9 * Math.max(1, Math.abs(current)) ? 0 : s;
}

/**
 * Units of the base currency per contract, read off the fills (cost is
 * amount × price × contract size); 1 for spot or when no fill says.
 */
export function contractSizeOf(fills: readonly MyTrade[]): number {
  for (const f of fills) {
    if (f.cost && f.amount > 0 && f.price > 0) {
      const size = f.cost / (f.amount * f.price);
      return Math.abs(size - 1) < 1e-6 ? 1 : Number(size.toPrecision(6));
    }
  }
  return 1;
}

export function sessionPnl(fills: readonly MyTrade[], opts: { sinceUs: number; quote?: string; startSize?: number; contractSize?: number }): SessionPnl {
  const unit = opts.contractSize ?? 1;
  const window = fills.filter((f) => f.ts_us >= opts.sinceUs && Number.isFinite(f.price) && Number.isFinite(f.amount)).sort((a, b) => a.ts_us - b.ts_us);
  const out: SessionPnl = { realized: 0, fees: 0, otherFees: [], fills: window.length, closes: 0, wins: 0, carried: 0 };
  const other = new Set<string>();
  let size = opts.startSize ?? 0;
  // NaN: the entry of a position older than the session.
  let entry = size ? Number.NaN : 0;
  for (const f of window) {
    if (f.fee && f.fee.cost) {
      if (!opts.quote || f.fee.currency === opts.quote) out.fees += f.fee.cost;
      else other.add(f.fee.currency);
    }
    const delta = signed(f);
    if (!delta) continue;
    if (size === 0 || Math.sign(size) === Math.sign(delta)) {
      const next = size + delta;
      entry = size === 0 ? f.price : (entry * Math.abs(size) + f.price * Math.abs(delta)) / Math.abs(next);
      size = next;
      continue;
    }
    const closing = Math.min(Math.abs(delta), Math.abs(size));
    if (Number.isNaN(entry)) out.carried++;
    else {
      const gain = (f.price - entry) * closing * unit * Math.sign(size);
      out.realized += gain;
      out.closes++;
      if (gain > 0) out.wins++;
    }
    const opening = Math.abs(delta) - closing;
    size += delta;
    if (opening > 1e-12) entry = f.price;
    else if (Math.abs(size) < 1e-9 * Math.max(1, closing)) {
      size = 0;
      entry = 0;
    }
  }
  out.otherFees = [...other].sort();
  return out;
}

/** Open P&L of a position: the exchange's figure, else from the mark and entry prices. */
export function unrealizedOf(p: Position | null | undefined): number {
  if (!p) return 0;
  if (p.unrealized_pnl !== null && Number.isFinite(p.unrealized_pnl)) return p.unrealized_pnl;
  if (p.mark_price === null || p.entry_price === null || !p.contracts) return 0;
  return (p.mark_price - p.entry_price) * p.contracts * (p.contract_size ?? 1) * (p.side === 'short' ? -1 : 1);
}
