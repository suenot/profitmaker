import type { BookLevel, Candle, Footprint, FootprintBar, FootprintLevel, Trade } from '@profitmaker/types/contract';

/**
 * Data structures the data client changes in place, so a burst of messages
 * costs no copies: sorted book sides, a ring of trades, merged candles, the
 * bars of a footprint.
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
  /**
   * Adds trades (oldest first); returns how many new ones it kept. Trades
   * older than the newest kept one (history answered after live prints) are
   * merged in time order, and the newest `capacity` stay, so late history
   * never pushes out newer prints.
   */
  push(trades: readonly Trade[]): number {
    const batch = new Set<string>();
    const fresh = trades.filter((t) => !this.seen.has(t.id) && !batch.has(t.id) && batch.add(t.id));
    if (!fresh.length) return 0;
    const last = this.last();
    const inOrder = fresh.every((t, i) => t.ts_us >= (i ? fresh[i - 1]!.ts_us : (last?.ts_us ?? -Infinity)));
    if (!inOrder) return this.merge(fresh, batch);
    let added = 0;
    for (const t of fresh) {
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
  private merge(fresh: readonly Trade[], freshIds: ReadonlySet<string>): number {
    const kept = this.toArray()
      .concat(fresh)
      .sort((a, b) => a.ts_us - b.ts_us)
      .slice(-this.capacity);
    this.start = 0;
    this.count = kept.length;
    kept.forEach((t, i) => (this.buf[i] = t));
    this.seen = new Set(kept.map((t) => t.id));
    return kept.filter((t) => freshIds.has(t.id)).length;
  }

  /** Oldest first. */
  toArray(): Trade[] {
    const out: Trade[] = [];
    for (let i = 0; i < this.count; i++) out.push(this.buf[(this.start + i) % this.capacity]!);
    return out;
  }
  has(id: string): boolean {
    return this.seen.has(id);
  }
  first(): Trade | undefined {
    return this.count ? this.buf[this.start] : undefined;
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

/** What a footprint says besides its instrument: the bars, oldest first, and what they are made of. */
export type FootprintView = Pick<Footprint, 'bars' | 'price_step' | 'since_us' | 'ts_precision'>;

/**
 * The newest `max` bars of a footprint. The server sends totals, so a level
 * that changed takes the place of the old one.
 */
export class FootprintBars {
  private readonly bars = new Map<number, { bar: Omit<FootprintBar, 'levels'>; levels: Map<number, FootprintLevel> }>();
  private head: Omit<FootprintView, 'bars'> | null = null;
  constructor(readonly max: number) {}

  /** A snapshot: nothing received before counts. */
  replace(f: Footprint): void {
    this.bars.clear();
    this.apply(f);
  }

  /** An update: the bars and levels that changed. */
  apply(f: Footprint): void {
    this.head = { price_step: f.price_step, since_us: f.since_us, ts_precision: f.ts_precision };
    for (const { levels, ...bar } of f.bars) {
      let kept = this.bars.get(bar.ts_us);
      if (kept) kept.bar = bar;
      else this.bars.set(bar.ts_us, (kept = { bar, levels: new Map() }));
      for (const l of levels) kept.levels.set(l[0], l);
    }
    const over = this.bars.size - this.max;
    if (over > 0) for (const ts of this.starts().slice(0, over)) this.bars.delete(ts);
  }

  /** A copy for the UI; null before the first data. Its levels are never changed in place, so they are shared. */
  snapshot(): FootprintView | null {
    if (!this.head) return null;
    return { ...this.head, bars: this.starts().map((ts) => ({ ...this.bars.get(ts)!.bar, levels: [...this.bars.get(ts)!.levels.values()] })) };
  }

  private starts(): number[] {
    return [...this.bars.keys()].sort((a, b) => a - b);
  }
}
