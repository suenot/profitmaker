import type { BookLevel, Candle, Timeframe, Trade } from '@profitmaker/types/contract';

const MINUTE_US = 60_000_000;
const TIMEFRAME_MINUTES: Record<Timeframe, number> = {
  '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '6h': 360, '12h': 720, '1d': 1440, '1w': 10_080, '1M': 43_200,
};

/** Length of one candle in µs; a month counts as 30 days (a page boundary, not a calendar). */
export function timeframeUs(tf: Timeframe): number {
  return TIMEFRAME_MINUTES[tf] * MINUTE_US;
}

/**
 * Data structures the data client changes in place, so a burst of messages
 * costs no copies: sorted book sides, a ring of trades, merged candles.
 */

/** One side of an order book, sorted best first, changed in place. */
export class BookSide {
  readonly levels: BookLevel[] = [];
  constructor(readonly descending: boolean) {}

  /** Index of price, or -(insertion point) - 1. */
  private find(price: number): number {
    let lo = 0;
    let hi = this.levels.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const p = this.levels[mid]![0];
      if (p === price) return mid;
      const before = this.descending ? p > price : p < price;
      if (before) lo = mid + 1;
      else hi = mid - 1;
    }
    return -lo - 1;
  }

  replace(levels: readonly BookLevel[]): void {
    this.levels.length = 0;
    for (const [p, a] of levels) if (a > 0) this.levels.push([p, a]);
    this.levels.sort((x, y) => (this.descending ? y[0] - x[0] : x[0] - y[0]));
  }

  /** A level from a delta: amount 0 removes it. */
  set(price: number, amount: number): void {
    const i = this.find(price);
    if (i >= 0) {
      if (amount > 0) this.levels[i]![1] = amount;
      else this.levels.splice(i, 1);
    } else if (amount > 0) {
      this.levels.splice(-i - 1, 0, [price, amount]);
    }
  }

  /** A copy whose levels are new tuples: safe to hand to the UI. */
  snapshot(depth = Infinity): BookLevel[] {
    const n = Math.min(depth, this.levels.length);
    const out: BookLevel[] = [];
    for (let i = 0; i < n; i++) out.push([this.levels[i]![0], this.levels[i]![1]]);
    return out;
  }
}

/** The newest `capacity` trades, oldest first; a trade seen before (by id) is skipped. */
export class TradeRing {
  private buf: Trade[];
  private start = 0;
  private count = 0;
  private seen = new Set<string>();
  constructor(readonly capacity: number) {
    this.buf = Array.from<Trade>({ length: capacity });
  }
  get length(): number {
    return this.count;
  }
  /** Adds trades (oldest first); returns how many were new. */
  push(trades: readonly Trade[]): number {
    let added = 0;
    for (const t of trades) {
      if (this.seen.has(t.id)) continue;
      if (this.count === this.capacity) {
        const old = this.buf[this.start]!;
        this.seen.delete(old.id);
        this.buf[this.start] = t;
        this.start = (this.start + 1) % this.capacity;
      } else {
        this.buf[(this.start + this.count) % this.capacity] = t;
        this.count++;
      }
      this.seen.add(t.id);
      added++;
    }
    return added;
  }
  /** Oldest first. */
  toArray(): Trade[] {
    const out: Trade[] = [];
    for (let i = 0; i < this.count; i++) out.push(this.buf[(this.start + i) % this.capacity]!);
    return out;
  }
  last(): Trade | undefined {
    return this.count ? this.buf[(this.start + this.count - 1) % this.capacity] : undefined;
  }
  clear(): void {
    this.start = 0;
    this.count = 0;
    this.seen.clear();
  }
}

/**
 * Merges new or changed candles into a list sorted by open time: a candle
 * with a known open time replaces it, a newer one is appended. At most
 * `max` candles are kept (the oldest go).
 */
export function mergeCandles(into: Candle[], incoming: readonly Candle[], max: number): void {
  for (const c of incoming) {
    const last = into[into.length - 1];
    if (!last || c.ts_us > last.ts_us) {
      into.push(c);
      continue;
    }
    if (c.ts_us === last.ts_us) {
      into[into.length - 1] = c;
      continue;
    }
    let lo = 0;
    let hi = into.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const t = into[mid]!.ts_us;
      if (t === c.ts_us) {
        into[mid] = c;
        lo = -1;
        break;
      }
      if (t < c.ts_us) lo = mid + 1;
      else hi = mid - 1;
    }
    if (lo >= 0) into.splice(lo, 0, c);
  }
  if (into.length > max) into.splice(0, into.length - max);
}
