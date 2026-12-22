import { asTsUs, FOOTPRINT_MAX_BARS, footprintTimeframeUs, type FootprintBar, type FootprintTimeframe, type Trade } from '@profitmaker/types/contract';

/**
 * The trades of one instrument, added up per price level and slice of time:
 * what a footprint chart is drawn from. Keeping sums instead of trades makes
 * hours of a busy market a few thousand numbers.
 *
 * Two layers, because a five-minute bar needs neither five-second slices nor
 * the finest prices: one for the bars under a minute, one for the rest. Each
 * keeps as many bars as an answer can carry.
 */

const MINUTE_US = 60_000_000;
/** Trade ids remembered to drop repeats: reads of recent trades overlap the live ones. */
const SEEN_TRADES = 5_000;
/** Level and slice pairs a layer keeps; past it the oldest slices go first. */
export const MAX_CELLS = 40_000;
/** Finest level as a part of the price, rounded down to a power of ten: 0.1 at a price of 88,000. */
const FINEST = 1e-5;
/** How far the price may leave the range its levels were chosen for before they are chosen again. */
const REGRID = 3;

interface Slice {
  open: number;
  openAt: number;
  high: number;
  low: number;
  close: number;
  closeAt: number;
  trades: number;
  /** Level number to [bid, ask]. */
  cells: Map<number, [number, number]>;
}

interface Layer {
  slice_us: number;
  keep_us: number;
  /** Powers of ten its levels are coarser than the finest ones. */
  coarser: number;
  slices: Map<number, Slice>;
  cells: number;
  /** Start of the oldest slice. */
  oldest: number;
  /** Slices before this time were dropped. */
  floor: number;
}

/** Levels that changed, per start of the bar: see FootprintTape.mark. */
export type FootprintMarks = Map<number, Set<number>>;

const layer = (slice_us: number, longest: FootprintTimeframe, coarser: number): Layer => ({
  slice_us,
  // One bar more than an answer carries: the oldest one loses its slices one by one.
  keep_us: (FOOTPRINT_MAX_BARS + 1) * footprintTimeframeUs(longest),
  coarser,
  slices: new Map(),
  cells: 0,
  oldest: Infinity,
  floor: 0,
});

const levelOf = (price: number, exp: number) => Math.round(exp < 0 ? price * 10 ** -exp : price / 10 ** exp);
const priceOf = (level: number, exp: number) => (exp < 0 ? level / 10 ** -exp : level * 10 ** exp);
const startOf = (ts: number, length: number) => ts - (ts % length);
/** Sums of decimals without their binary tail: 0.3 instead of 0.30000000000000004. */
const tidy = (v: number) => Number(v.toPrecision(12));

export class FootprintTape {
  private readonly fine = layer(5_000_000, '30s', 0);
  private readonly coarse = layer(MINUTE_US, '5m', 1);
  private readonly seen = new Set<string>();
  /** Power of ten of the finest level; null before the first trade. */
  private exp: number | null = null;
  private first: number | null = null;
  private last: number | null = null;

  /** Time of the newest trade, null before the first. */
  get lastTsUs(): number | null {
    return this.last;
  }

  get empty(): boolean {
    return this.last === null;
  }

  /**
   * Adds the trades it has not seen, in any order. `regridded` says that the
   * price has moved so far that the levels were chosen again: whoever follows
   * changed levels needs all of them.
   */
  add(trades: readonly Trade[]): { added: Trade[]; regridded: boolean } {
    const added: Trade[] = [];
    for (const t of trades) {
      if (this.seen.has(t.id)) continue;
      this.remember(t.id);
      added.push(t);
      this.exp ??= this.expFor(t.price);
      this.put(this.fine, t);
      this.put(this.coarse, t);
      if (this.first === null || t.ts_us < this.first) this.first = t.ts_us;
      if (this.last === null || t.ts_us > this.last) this.last = t.ts_us;
    }
    if (added.length === 0) return { added, regridded: false };
    this.trim(this.fine);
    this.trim(this.coarse);
    return { added, regridded: this.regrid(added[added.length - 1]!.price) };
  }

  /** Distance between the finest levels of a timeframe. */
  priceStep(tf: FootprintTimeframe): number | null {
    return this.exp === null ? null : priceOf(1, this.exp + this.layerOf(tf).coarser);
  }

  /** From when on every trade is in the bars of a timeframe. */
  sinceUs(tf: FootprintTimeframe): number | null {
    return this.first === null ? null : Math.max(this.first, this.layerOf(tf).floor);
  }

  /** The last bars, oldest first. A bar that has lost a part to the limits is left out. */
  bars(tf: FootprintTimeframe, limit = FOOTPRINT_MAX_BARS): FootprintBar[] {
    const l = this.layerOf(tf);
    const length = footprintTimeframeUs(tf);
    const starts = new Set<number>();
    for (const ts of l.slices.keys()) if (startOf(ts, length) >= l.floor) starts.add(startOf(ts, length));
    return [...starts]
      .sort((a, b) => a - b)
      .slice(-limit)
      .flatMap((ts) => this.bar(l, ts, length) ?? []);
  }

  /** Notes which levels of which bars these trades changed. */
  mark(tf: FootprintTimeframe, marks: FootprintMarks, trades: readonly Trade[]): void {
    if (this.exp === null) return;
    const l = this.layerOf(tf);
    const length = footprintTimeframeUs(tf);
    for (const t of trades) {
      const ts = startOf(t.ts_us, length);
      let levels = marks.get(ts);
      if (!levels) marks.set(ts, (levels = new Set()));
      levels.add(levelOf(t.price, this.exp + l.coarser));
    }
  }

  /** The marked bars with their marked levels, as they are now. */
  changes(tf: FootprintTimeframe, marks: FootprintMarks): FootprintBar[] {
    const l = this.layerOf(tf);
    return [...marks.keys()]
      .filter((ts) => ts >= l.floor)
      .sort((a, b) => a - b)
      .flatMap((ts) => this.bar(l, ts, footprintTimeframeUs(tf), marks.get(ts)) ?? []);
  }

  private layerOf(tf: FootprintTimeframe): Layer {
    return footprintTimeframeUs(tf) < MINUTE_US ? this.fine : this.coarse;
  }

  private expFor(price: number): number {
    return Math.floor(Math.log10((Math.abs(price) || 1) * FINEST));
  }

  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > SEEN_TRADES) this.seen.delete(this.seen.values().next().value!);
  }

  private put(l: Layer, t: Trade): void {
    const ts = startOf(t.ts_us, l.slice_us);
    if (ts < l.floor) return;
    let s = l.slices.get(ts);
    if (!s) {
      s = { open: t.price, openAt: t.ts_us, high: t.price, low: t.price, close: t.price, closeAt: t.ts_us, trades: 0, cells: new Map() };
      l.slices.set(ts, s);
      l.oldest = Math.min(l.oldest, ts);
    }
    if (t.ts_us < s.openAt) [s.open, s.openAt] = [t.price, t.ts_us];
    if (t.ts_us >= s.closeAt) [s.close, s.closeAt] = [t.price, t.ts_us];
    s.high = Math.max(s.high, t.price);
    s.low = Math.min(s.low, t.price);
    s.trades += 1;
    const level = levelOf(t.price, this.exp! + l.coarser);
    let cell = s.cells.get(level);
    if (!cell) {
      s.cells.set(level, (cell = [0, 0]));
      l.cells += 1;
    }
    cell[t.side === 'sell' ? 0 : 1] += t.amount;
  }

  private trim(l: Layer): void {
    const from = startOf(this.last!, l.slice_us) - l.keep_us;
    if (l.oldest >= from && l.cells <= MAX_CELLS) return;
    for (const ts of [...l.slices.keys()].sort((a, b) => a - b)) {
      l.oldest = ts;
      if (ts >= from && (l.cells <= MAX_CELLS || l.slices.size === 1)) break;
      l.cells -= l.slices.get(ts)!.cells.size;
      l.slices.delete(ts);
      l.floor = Math.max(l.floor, from, ts + l.slice_us);
    }
  }

  /** Chooses the levels again once the price is far from where they were chosen. */
  private regrid(price: number): boolean {
    const from = this.exp!;
    const ratio = ((Math.abs(price) || 1) * FINEST) / 10 ** from;
    if (ratio >= 1 / REGRID && ratio < 10 * REGRID) return false;
    this.exp = this.expFor(price);
    for (const l of [this.fine, this.coarse]) {
      l.cells = 0;
      for (const s of l.slices.values()) {
        const cells: Slice['cells'] = new Map();
        for (const [level, [bid, ask]] of s.cells) {
          const to = levelOf(priceOf(level, from + l.coarser), this.exp + l.coarser);
          const cell = cells.get(to);
          if (cell) [cell[0], cell[1]] = [cell[0] + bid, cell[1] + ask];
          else cells.set(to, [bid, ask]);
        }
        s.cells = cells;
        l.cells += cells.size;
      }
    }
    return true;
  }

  private bar(l: Layer, start: number, length: number, only?: ReadonlySet<number>): FootprintBar | null {
    let bar: Omit<Slice, 'openAt' | 'closeAt' | 'cells'> | null = null;
    const cells: Slice['cells'] = new Map();
    for (let ts = start; ts < start + length; ts += l.slice_us) {
      const s = l.slices.get(ts);
      if (!s) continue;
      if (bar === null) bar = { open: s.open, high: s.high, low: s.low, close: s.close, trades: s.trades };
      else {
        bar.high = Math.max(bar.high, s.high);
        bar.low = Math.min(bar.low, s.low);
        bar.close = s.close;
        bar.trades += s.trades;
      }
      for (const [level, [bid, ask]] of s.cells) {
        if (only && !only.has(level)) continue;
        const cell = cells.get(level);
        if (cell) [cell[0], cell[1]] = [cell[0] + bid, cell[1] + ask];
        else cells.set(level, [bid, ask]);
      }
    }
    if (bar === null) return null;
    const exp = this.exp! + l.coarser;
    return { ts_us: asTsUs(start), ...bar, levels: [...cells].map(([level, [bid, ask]]) => [priceOf(level, exp), tidy(bid), tidy(ask)]) };
  }
}
