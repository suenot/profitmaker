import type { BookLevel, ConditionalOrder, Order, Trade } from '@profitmaker/types/contract';
import type { TradeGap } from '../../data/tape';
import { KIND_TAG, conditionalLevel } from '../../trading/conditionals';
import { GROUP_MULTIPLIERS, stepDecimals } from '../orderbook/book';

/**
 * The DOM Ladder's model: a fixed grid of prices at multiples of the step, the
 * book, your own working orders and the recent prints summed per row. Rows are
 * integer indexes (price = index × step), so a row keeps its identity while
 * the book moves and no float price is ever a map key.
 *
 * Bids and buy orders go down to the row floor, asks and sell orders up to
 * the row ceiling, as in the grouped order book: a grouped best bid never
 * shows at or above the grouped best ask. A print goes the way its taker
 * went: a taker buy lifted an ask, so it lands on the ask's row.
 */

/** Prints summed in the volume column: this long before the last print. */
export const VOLUME_WINDOW_US = 120_000_000;

/** The integer a ratio stands for when float noise moved it off one (100.3 / 0.1, 1000 / 0.00001). */
const near = (r: number): number | null => {
  const n = Math.round(r);
  return Math.abs(r - n) <= 1e-9 * Math.max(1, Math.abs(r)) ? n : null;
};
export const bidIndex = (price: number, step: number) => {
  const r = price / step;
  return near(r) ?? Math.floor(r);
};
export const askIndex = (price: number, step: number) => {
  const r = price / step;
  return near(r) ?? Math.ceil(r);
};
/**
 * The row of a conditional order's level: the first row the price must reach
 * for it to fire, up for one that fires at or above, down for at or below.
 * Only float noise of a few ulps snaps to a row: a trigger such as
 * 100000.00001 is a real price, not noise, and keeps its direction.
 */
export const levelIndex = (level: number, step: number, above: boolean) => {
  const r = level / step;
  const n = Math.round(r);
  if (Math.abs(r - n) <= 16 * Number.EPSILON * Math.max(1, Math.abs(r))) return n;
  return above ? Math.ceil(r) : Math.floor(r);
};
export const priceAt = (index: number, step: number) => Number((index * step).toFixed(stepDecimals(step)));

/**
 * The grouping that shows the top of the book on readable prices: the
 * smallest offered multiple of the tick at or above the median gap between
 * the top ten levels of each side. A book quoted at every tick keeps the tick.
 */
export function autoMultiplier(tick: number, bids: readonly BookLevel[], asks: readonly BookLevel[]): number {
  if (!(tick > 0)) return 1;
  const gaps: number[] = [];
  for (const side of [bids, asks]) {
    for (let i = 1; i < Math.min(side.length, 11); i++) {
      const gap = Math.abs(side[i]![0] - side[i - 1]![0]);
      if (gap > 0) gaps.push(gap);
    }
  }
  if (gaps.length === 0) return 1;
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)]!;
  return GROUP_MULTIPLIERS.find((m) => tick * m >= median * (1 - 1e-6)) ?? GROUP_MULTIPLIERS[GROUP_MULTIPLIERS.length - 1]!;
}

/**
 * The prints of a time window. The shared tape keeps the last 1000 prints,
 * fewer than a busy market prints in two minutes, so the ladder (and the
 * Scalper) keeps its own copy: new prints are appended as they arrive and the
 * ones older than the window before the newest are dropped, as are the oldest
 * beyond `cap`.
 */
export class PrintWindow {
  /** Where prints may be missing between the ones kept, oldest first. */
  gaps: readonly TradeGap[] = [];
  private prints: Trade[] = [];
  private seen = new Set<string>();
  private floor = { ts_us: -Infinity, id: '' };
  private total = 0;

  constructor(
    private readonly windowUs: number = VOLUME_WINDOW_US,
    private readonly cap: number = Infinity,
  ) {}

  /**
   * Adds the prints of a tape snapshot not seen yet; returns the window.
   * `gaps` are the ones of that snapshot. The tape forgets a gap with the
   * prints before it; this window can still have those, so it keeps the gap.
   * Late history that arrives after newer prints is merged in time order (and
   * by id when times match) instead of being dropped, then the window and the
   * cap keep the newest prints.
   */
  ingest(tape: readonly Trade[], gaps: readonly TradeGap[] = []): readonly Trade[] {
    const prints = this.add(tape);
    const begins = tape[0]?.ts_us ?? Infinity;
    const first = prints[0]?.ts_us ?? Infinity;
    this.gaps = [...this.gaps.filter((g) => g.to_us <= begins), ...gaps].filter((g) => g.to_us > first);
    return prints;
  }

  private add(tape: readonly Trade[]): readonly Trade[] {
    const fresh: Trade[] = [];
    const batch = new Set<string>();
    for (const t of tape) {
      if (this.seen.has(t.id) || batch.has(t.id)) continue;
      if (t.ts_us < this.floor.ts_us || (t.ts_us === this.floor.ts_us && t.id <= this.floor.id)) continue;
      batch.add(t.id);
      fresh.push(t);
    }
    if (!fresh.length) return this.prints;
    this.total += fresh.length;
    const ordered = fresh.every((t, i) => {
      const prev = i ? fresh[i - 1]! : this.prints[this.prints.length - 1];
      return !prev || prev.ts_us < t.ts_us || (prev.ts_us === t.ts_us && prev.id <= t.id);
    });
    const merged = ordered
      ? this.prints.concat(fresh)
      : this.prints.concat(fresh).sort((a, b) => a.ts_us - b.ts_us || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const since = merged[merged.length - 1]!.ts_us - this.windowUs;
    let start = 0;
    while (start < merged.length && merged[start]!.ts_us < since) start++;
    if (merged.length - start > this.cap) start = merged.length - this.cap;
    for (const t of fresh) this.seen.add(t.id);
    for (let i = 0; i < start; i++) this.seen.delete(merged[i]!.id);
    if (start) {
      const dropped = merged[start - 1]!;
      this.floor = { ts_us: dropped.ts_us, id: dropped.id };
    }
    this.prints = start ? merged.slice(start) : merged;
    return this.prints;
  }

  /** How many prints came in before the first one kept: a print's place in the whole stream. */
  get firstIndex(): number {
    return this.total - this.prints.length;
  }
}

/** The next offered multiplier up (+1) or down (-1) from `current`. */
export function stepMultiplier(current: number, dir: 1 | -1): number {
  const i = GROUP_MULTIPLIERS.findIndex((m) => m >= current);
  const at = i < 0 ? GROUP_MULTIPLIERS.length - 1 : i;
  return GROUP_MULTIPLIERS[Math.max(0, Math.min(GROUP_MULTIPLIERS.length - 1, at + dir))]!;
}

export interface LadderRow {
  index: number;
  price: number;
  bid: number;
  ask: number;
  /** Remaining size of your open buy and sell orders on this row. */
  myBid: number;
  myAsk: number;
  /** Ids of those orders, for a cancel on the row. */
  myBidIds: string[];
  myAskIds: string[];
  /** Size printed on this row in the volume window. */
  traded: number;
  /** Conditional orders the server keeps that fire at this row, per side of the order they place. */
  condBuy?: CondCell;
  condSell?: CondCell;
}

/** Conditional orders on one row and side: their size (an OCO group counts once) and tags ("SL", "TP/TS"). */
export interface CondCell {
  size: number;
  tag: string;
  orders: ConditionalOrder[];
}

export interface Ladder {
  rows: LadderRow[];
  /** Rows of the grouped best bid and ask; null for an empty side. */
  bestBid: number | null;
  bestAsk: number | null;
  /** Row of the last print. */
  last: number | null;
  maxSize: number;
  maxTraded: number;
}

/** The row in the middle of the book, or null without one. */
export function midIndex(bids: readonly BookLevel[], asks: readonly BookLevel[], step: number): number | null {
  const b = bids[0]?.[0];
  const a = asks[0]?.[0];
  const mid = b !== undefined && a !== undefined ? (a + b) / 2 : (b ?? a);
  return mid === undefined || !(step > 0) ? null : Math.round(mid / step);
}

function add(map: Map<number, number>, k: number, v: number) {
  map.set(k, (map.get(k) ?? 0) + v);
}

export function buildLadder(input: {
  bids: readonly BookLevel[];
  asks: readonly BookLevel[];
  orders: readonly Order[];
  trades: readonly Trade[];
  /** Conditional orders of the instrument; each sits on the row of the price it fires at. */
  conditionals?: readonly ConditionalOrder[];
  step: number;
  /** Row in the middle of the view. */
  center: number;
  /** Rows in the view. */
  count: number;
}): Ladder {
  const { step } = input;
  const bid = new Map<number, number>();
  const ask = new Map<number, number>();
  for (const [p, a] of input.bids) add(bid, bidIndex(p, step), a);
  for (const [p, a] of input.asks) add(ask, askIndex(p, step), a);

  const my = { buy: new Map<number, { size: number; ids: string[] }>(), sell: new Map<number, { size: number; ids: string[] }>() };
  for (const o of input.orders) {
    if (o.status !== 'open' || o.price === null || !(o.price > 0)) continue;
    const left = o.remaining ?? Math.max(0, o.amount - o.filled);
    if (!(left > 0)) continue;
    const k = o.side === 'buy' ? bidIndex(o.price, step) : askIndex(o.price, step);
    const row = my[o.side].get(k) ?? { size: 0, ids: [] };
    row.size += left;
    row.ids.push(o.id);
    my[o.side].set(k, row);
  }

  const traded = new Map<number, number>();
  const tradeIndex = (t: Trade) => (t.side === 'buy' ? askIndex(t.price, step) : bidIndex(t.price, step));
  let lastTrade: Trade | null = null;
  for (const t of input.trades) if (!lastTrade || t.ts_us >= lastTrade.ts_us) lastTrade = t;
  if (lastTrade) {
    const since = lastTrade.ts_us - VOLUME_WINDOW_US;
    for (const t of input.trades) if (t.ts_us >= since) add(traded, tradeIndex(t), t.amount);
  }

  // A conditional order sits in the own-orders column of the side it places, on the first row the price
  // must reach for it to fire: rounded up for one that fires at or above its level, down for at or below.
  // Orders of one OCO group count once (only one of them fires).
  const cond = { buy: new Map<number, CondCell>(), sell: new Map<number, CondCell>() };
  const condSizes = new Map<CondCell, Map<string, number>>();
  for (const o of input.conditionals ?? []) {
    if (o.status !== 'active') continue;
    const level = conditionalLevel(o);
    if (level === null || !(level > 0)) continue;
    const k = levelIndex(level, step, o.kind === 'trailing_stop' ? o.side === 'buy' : o.when === 'above');
    const cell = cond[o.side].get(k) ?? { size: 0, tag: '', orders: [] };
    cell.orders.push(o);
    const sizes = condSizes.get(cell) ?? new Map<string, number>();
    const key = o.oco_group ?? o.id;
    sizes.set(key, Math.max(sizes.get(key) ?? 0, o.amount));
    condSizes.set(cell, sizes);
    cell.size = [...sizes.values()].reduce((a, b) => a + b, 0);
    const tags = new Set(cell.orders.map((x) => KIND_TAG[x.kind]));
    cell.tag = [...tags].join('/');
    cond[o.side].set(k, cell);
  }

  const count = Math.max(1, Math.floor(input.count));
  const top = input.center + Math.floor((count - 1) / 2);
  const rows: LadderRow[] = [];
  let maxSize = 0;
  let maxTraded = 0;
  for (let k = top; k > top - count; k--) {
    const b = bid.get(k) ?? 0;
    const a = ask.get(k) ?? 0;
    const tr = traded.get(k) ?? 0;
    const mb = my.buy.get(k);
    const ms = my.sell.get(k);
    maxSize = Math.max(maxSize, b, a);
    maxTraded = Math.max(maxTraded, tr);
    const row: LadderRow = { index: k, price: priceAt(k, step), bid: b, ask: a, myBid: mb?.size ?? 0, myAsk: ms?.size ?? 0, myBidIds: mb?.ids ?? [], myAskIds: ms?.ids ?? [], traded: tr };
    const cb = cond.buy.get(k);
    const cs = cond.sell.get(k);
    if (cb) row.condBuy = cb;
    if (cs) row.condSell = cs;
    rows.push(row);
  }
  return {
    rows,
    bestBid: input.bids.length ? bidIndex(input.bids[0]![0], step) : null,
    bestAsk: input.asks.length ? askIndex(input.asks[0]![0], step) : null,
    last: lastTrade ? tradeIndex(lastTrade) : null,
    maxSize,
    maxTraded,
  };
}
