import type { BookLevel } from '@profitmaker/types/contract';
import { bool, number, oneOf, readConfig } from '../config';
import { decimalsOf } from '../format';
import { readLookOverride, type WidgetLookOverride } from '../look';

/** Price steps offered, in ticks of the instrument. 1 shows the raw book. */
export const GROUP_MULTIPLIERS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000] as const;
export const DEPTHS = [5, 10, 20, 50] as const;
export const PRICE_DECIMALS = [0, 1, 2, 4, 8] as const;
export const AMOUNT_DECIMALS = [0, 2, 4, 6, 8] as const;
/** Levels per side read to infer the tick; the top of the book is enough. */
export const TICK_SAMPLE_LEVELS = 50;

export type OrderBookView = 'book' | 'depth';

/** The order book's settings, kept in the widget config. */
export interface OrderBookConfig {
  /** Levels per side when the window's height is not known yet; otherwise the levels fill the window. */
  displayDepth: number;
  showCumulative: boolean;
  /** Price decimals when the exchange gives no price step (a lower bound: prices that need more get more). */
  priceDecimals: number;
  /** Size decimals when the exchange gives no lot step. */
  amountDecimals: number;
  /** Price grouping in ticks of the instrument; 1 shows the raw book. */
  groupMultiplier: number;
  /** Ladder of levels, or the cumulative depth chart. */
  view: OrderBookView;
  look: WidgetLookOverride | undefined;
}

export const ORDERBOOK_DEFAULTS: OrderBookConfig = {
  displayDepth: 10,
  showCumulative: true,
  priceDecimals: 2,
  amountDecimals: 4,
  groupMultiplier: 1,
  view: 'book',
  look: undefined,
};

const int = (min: number, max: number) => (raw: unknown, fallback: number) => {
  const n = number(min, max)(raw, fallback);
  return Number.isInteger(n) ? n : fallback;
};

export function readOrderBookConfig(raw: Readonly<Record<string, unknown>> | null | undefined): OrderBookConfig {
  return readConfig(raw, ORDERBOOK_DEFAULTS, {
    displayDepth: int(1, 500),
    showCumulative: bool,
    priceDecimals: int(0, 12),
    amountDecimals: int(0, 12),
    groupMultiplier: oneOf<number>(GROUP_MULTIPLIERS),
    view: oneOf<OrderBookView>(['book', 'depth']),
    look: (r) => readLookOverride(r),
  });
}

/** Decimal places a step needs to print exactly (0.25 needs 2, 10 needs 0, 2e-9 needs 9). */
export function stepDecimals(step: number): number {
  return decimalsOf(step, 12);
}

export const formatStep = (step: number): string => step.toFixed(stepDecimals(step));

/** The smallest gap between prices, snapped down to a power of ten; fallback when there is no gap. */
export function inferTickSize(prices: readonly number[], fallback: number): number {
  const distinct = Array.from(new Set(prices.filter((p) => Number.isFinite(p)))).sort((a, b) => a - b);
  let min = Infinity;
  for (let i = 1; i < distinct.length; i++) {
    const gap = distinct[i]! - distinct[i - 1]!;
    if (gap > 0 && gap < min) min = gap;
  }
  if (!Number.isFinite(min) || min <= 0) return fallback;
  // The epsilon matters: 100.01 - 100 is 0.00999…, whose log10 floors to -3.
  return Math.pow(10, Math.floor(Math.log10(min) + 1e-9));
}

/**
 * The instrument's tick, read off the book. `previous` (the tick seen so far
 * for the same instrument) keeps it from growing when a thin book has wide gaps.
 */
export function bookTickSize(prices: readonly number[], previous?: number): number {
  const finite = prices.filter((p) => Number.isFinite(p) && p > 0);
  const mid = finite.length > 0 ? finite.reduce((a, b) => a + b, 0) / finite.length : 1;
  // No usable gap yet: a step near 0.01% of the price, also a power of ten.
  const fallback = 10 ** Math.floor(Math.log10(mid * 1e-4) + 1e-9);
  const tick = inferTickSize(finite, previous ?? fallback);
  return previous !== undefined ? Math.min(previous, tick) : tick;
}

/**
 * The instrument's tick read off the decimals of its prices (88408.49 gives
 * 0.01), for when `market.info` has no price step. `previous` (the finest
 * tick seen for the same instrument) keeps it from growing when the prices on
 * screen happen to end in zeros.
 */
export function decimalsTick(prices: readonly number[], previous?: number): number | undefined {
  let d = -1;
  for (const p of prices) if (Number.isFinite(p) && p > 0) d = Math.max(d, decimalsOf(p, 12));
  if (d < 0) return previous;
  const tick = Number((10 ** -d).toFixed(d));
  return previous !== undefined ? Math.min(previous, tick) : tick;
}

/** The top of the raw book: best prices, mid and spread (in price and basis points); null when a side is empty. */
export function topOf(bids: readonly BookLevel[], asks: readonly BookLevel[]): { bid: number; ask: number; mid: number; spread: number; spreadBps: number } | null {
  const bid = bids[0]?.[0];
  const ask = asks[0]?.[0];
  if (bid === undefined || ask === undefined || !Number.isFinite(bid) || !Number.isFinite(ask)) return null;
  const mid = (bid + ask) / 2;
  const spread = ask - bid;
  return { bid, ask, mid, spread, spreadBps: mid > 0 ? (spread / mid) * 1e4 : 0 };
}

/** Share of the bid size among the shown levels of both sides (0.5 when the book is empty). */
export function bidShare(rows: { bids: readonly BookRow[]; asks: readonly BookRow[] }): number {
  let b = 0;
  let a = 0;
  for (const r of rows.bids) b += r.amount;
  for (const r of rows.asks) a += r.amount;
  return b + a > 0 ? b / (b + a) : 0.5;
}

/** Levels per side that fit a body of `height` px with one middle line, at least one. */
export function levelsThatFit(height: number, rowHeight: number): number {
  return Math.max(1, Math.floor((height - rowHeight) / (2 * rowHeight)));
}

/** One row of the book: price, size, notional and size from the best price to here. */
export interface BookRow {
  price: number;
  amount: number;
  total: number;
  cumulative: number;
}

/**
 * Sum one side into buckets of `step`. Bids go down to the bucket floor and
 * asks up to the bucket ceiling, so a grouped best bid never meets the
 * grouped best ask. Bids come out highest first, asks lowest first.
 */
export function groupSide(levels: readonly BookLevel[], step: number, side: 'bid' | 'ask'): BookRow[] {
  const decimals = stepDecimals(step);
  const buckets = new Map<number, BookRow>();
  for (const [price, amount] of levels) {
    if (!Number.isFinite(price) || !Number.isFinite(amount)) continue;
    const ratio = price / step;
    // The epsilon absorbs float noise: 100.3 / 0.1 is 1002.9999…, which belongs to 1003.
    const key = side === 'bid' ? Math.floor(ratio + 1e-9) : Math.ceil(ratio - 1e-9);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.amount += amount;
      bucket.total += price * amount;
    } else {
      buckets.set(key, { price: Number((key * step).toFixed(decimals)), amount, total: price * amount, cumulative: 0 });
    }
  }
  return [...buckets.values()].sort((a, b) => (side === 'bid' ? b.price - a.price : a.price - b.price));
}

export interface BookRows {
  /** Best (highest) first. */
  bids: BookRow[];
  /** Best (lowest) first. */
  asks: BookRow[];
  spread: number;
  spreadPct: number;
  /** Largest level size shown, for the ladder's volume bars. */
  maxAmount: number;
  /** Largest cumulative size shown, for depth bars. */
  maxCumulative: number;
}

/** The rows the widget shows: grouped when a step is given, cut to the depth, with running totals. */
export function buildRows(bids: readonly BookLevel[], asks: readonly BookLevel[], opts: { depth: number; step?: number | undefined }): BookRows {
  const take = (levels: readonly BookLevel[], side: 'bid' | 'ask'): BookRow[] => {
    // Grouped, the whole side is bucketed first so each row holds every level in its range.
    const rows = opts.step
      ? groupSide(levels, opts.step, side)
      : levels
          .slice(0, opts.depth)
          .filter(([p, a]) => Number.isFinite(p) && Number.isFinite(a))
          .map(([price, amount]) => ({ price, amount, total: price * amount, cumulative: 0 }));
    const shown = rows.slice(0, opts.depth);
    let running = 0;
    for (const r of shown) {
      running += r.amount;
      r.cumulative = running;
    }
    return shown;
  };
  const b = take(bids, 'bid');
  const a = take(asks, 'ask');
  const bestBid = b[0]?.price;
  const bestAsk = a[0]?.price;
  const spread = bestBid !== undefined && bestAsk !== undefined ? bestAsk - bestBid : 0;
  let maxAmount = 0;
  let maxCumulative = 0;
  for (const r of [...a, ...b]) {
    if (r.amount > maxAmount) maxAmount = r.amount;
    if (r.cumulative > maxCumulative) maxCumulative = r.cumulative;
  }
  return { bids: b, asks: a, spread, spreadPct: bestBid ? (spread / bestBid) * 100 : 0, maxAmount, maxCumulative };
}
