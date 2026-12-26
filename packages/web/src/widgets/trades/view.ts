import type { Trade } from '@profitmaker/types/contract';
import type { TradeGap } from '../../data/tape';
import { bool, number, oneOf, readConfig, text, type Reader } from '../config';
import { readLookOverride, type WidgetLookOverride } from '../look';

export type TradesSideFilter = 'all' | 'buy' | 'sell';
export type TradesSortBy = 'timestamp' | 'price' | 'amount';
export type TradesSortOrder = 'asc' | 'desc';

/**
 * Tape filters. Bounds stay strings so a half-typed number ("0.") survives;
 * an empty or unparsable bound is ignored.
 */
export interface TradesFilters {
  side: TradesSideFilter;
  minPrice: string;
  maxPrice: string;
  minAmount: string;
  maxAmount: string;
}

/** The trades tape's settings, kept in the widget config. */
export interface TradesConfig {
  tradesLimit: number;
  showTableHeader: boolean;
  showStats: boolean;
  /**
   * Quote value at or above which a print counts as large: in money, not
   * units, so one threshold reads the same on BTC and on a small coin.
   */
  largeTradeValue: number;
  highlightLarge: boolean;
  soundOnLarge: boolean;
  /** Merge consecutive prints at one price and side into one row. */
  mergeSamePrice: boolean;
  filters: TradesFilters;
  sortBy: TradesSortBy;
  sortOrder: TradesSortOrder;
  /** Keep the newest print in view when the tape is ordered by time. */
  autoScroll: boolean;
  look: WidgetLookOverride | undefined;
}

export const TRADES_LIMITS = [100, 200, 500, 1000] as const;

export const DEFAULT_FILTERS: TradesFilters = { side: 'all', minPrice: '', maxPrice: '', minAmount: '', maxAmount: '' };

/** What "Reset to Default" restores: the view settings, not the tape options. */
export const TRADES_VIEW_DEFAULTS = {
  filters: DEFAULT_FILTERS,
  sortBy: 'timestamp' as TradesSortBy,
  sortOrder: 'desc' as TradesSortOrder,
  autoScroll: true,
};

export const TRADES_DEFAULTS: TradesConfig = {
  tradesLimit: 500,
  showTableHeader: false,
  showStats: false,
  largeTradeValue: 50000,
  highlightLarge: true,
  soundOnLarge: false,
  mergeSamePrice: false,
  ...TRADES_VIEW_DEFAULTS,
  look: undefined,
};

const filtersReader: Reader<TradesFilters> = (raw, fallback) => {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    side: oneOf<TradesSideFilter>(['all', 'buy', 'sell'])(r.side, fallback.side),
    minPrice: text(r.minPrice, fallback.minPrice),
    maxPrice: text(r.maxPrice, fallback.maxPrice),
    minAmount: text(r.minAmount, fallback.minAmount),
    maxAmount: text(r.maxAmount, fallback.maxAmount),
  };
};

export function readTradesConfig(raw: Readonly<Record<string, unknown>> | null | undefined): TradesConfig {
  return readConfig(raw, TRADES_DEFAULTS, {
    tradesLimit: number(1, 1000),
    showTableHeader: bool,
    showStats: bool,
    largeTradeValue: number(0),
    highlightLarge: bool,
    soundOnLarge: bool,
    mergeSamePrice: bool,
    filters: filtersReader,
    sortBy: oneOf<TradesSortBy>(['timestamp', 'price', 'amount']),
    sortOrder: oneOf<TradesSortOrder>(['asc', 'desc']),
    autoScroll: bool,
    look: (r) => readLookOverride(r),
  });
}

function parseBound(value: string): number | null {
  if (!value.trim()) return null;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/** Where the newest print sits: top for newest first, bottom for oldest first, null when ordered by price or size. */
export function newestEdge(sortBy: TradesSortBy, sortOrder: TradesSortOrder): 'top' | 'bottom' | null {
  if (sortBy !== 'timestamp') return null;
  return sortOrder === 'desc' ? 'top' : 'bottom';
}

export interface TradesViewOptions {
  filters: TradesFilters;
  sortBy: TradesSortBy;
  sortOrder: TradesSortOrder;
  mergeSamePrice: boolean;
  /** Rows to show; 0 or less shows all. */
  limit: number;
  /** Where prints may be missing: the ones on both sides are not one order. */
  gaps?: readonly TradeGap[];
}

/** A test of one print against the filters (bounds parsed once). */
export function tradeFilter(filters: TradesFilters): (t: Trade) => boolean {
  const minPrice = parseBound(filters.minPrice);
  const maxPrice = parseBound(filters.maxPrice);
  const minAmount = parseBound(filters.minAmount);
  const maxAmount = parseBound(filters.maxAmount);
  return (t) =>
    (filters.side === 'all' || t.side === filters.side) &&
    (minPrice === null || t.price >= minPrice) &&
    (maxPrice === null || t.price <= maxPrice) &&
    (minAmount === null || t.amount >= minAmount) &&
    (maxAmount === null || t.amount <= maxAmount);
}

/**
 * A merged row is a new object: this gives the print whose time it shows, so
 * the row keeps that print's time precision.
 */
export const mergedSource = new WeakMap<Trade, Trade>();

/** Filter, sort, merge and cap the raw prints the way the settings say. */
export function processTrades(raw: readonly Trade[], o: TradesViewOptions): Trade[] {
  let rows = raw.filter(tradeFilter(o.filters));
  // An exchange splits one aggressive order into one print per resting order
  // it took; merging prints that follow each other in time at one price and
  // side shows the order the trader actually sent. Merged before sorting, so
  // a price or size order cannot join prints that were apart in time.
  if (o.mergeSamePrice && rows.length > 1) {
    const chronological = [...rows].sort((a, b) => a.ts_us - b.ts_us);
    const merged: Trade[] = [];
    for (const t of chronological) {
      const prev = merged[merged.length - 1];
      const apart = prev && o.gaps?.some((g) => g.from_us >= prev.ts_us && g.to_us <= t.ts_us);
      if (prev && !apart && prev.price === t.price && prev.side === t.side) {
        const later = t.ts_us >= prev.ts_us ? t : (mergedSource.get(prev) ?? prev);
        const row: Trade = { ...prev, amount: prev.amount + t.amount, ts_us: later.ts_us };
        mergedSource.set(row, later);
        merged[merged.length - 1] = row;
      } else {
        merged.push(t);
      }
    }
    rows = merged;
  }
  rows.sort((a, b) => {
    const c = o.sortBy === 'price' ? a.price - b.price : o.sortBy === 'amount' ? a.amount - b.amount : a.ts_us - b.ts_us;
    return o.sortOrder === 'asc' ? c : -c;
  });
  // An oldest-first tape keeps its newest end: the cap drops old prints.
  if (o.limit > 0 && rows.length > o.limit) {
    rows = newestEdge(o.sortBy, o.sortOrder) === 'bottom' ? rows.slice(-o.limit) : rows.slice(0, o.limit);
  }
  return rows;
}

export interface TapeStats {
  totalAmount: number;
  totalVolume: number;
  buyCount: number;
  sellCount: number;
}

export function tapeStats(rows: readonly Trade[]): TapeStats {
  let totalAmount = 0;
  let totalVolume = 0;
  let buyCount = 0;
  let sellCount = 0;
  for (const t of rows) {
    totalAmount += t.amount;
    totalVolume += t.price * t.amount;
    if (t.side === 'buy') buyCount++;
    else if (t.side === 'sell') sellCount++;
  }
  return { totalAmount, totalVolume, buyCount, sellCount };
}

/**
 * How strongly a row is tinted: large prints get a stronger tint, scaled by
 * how far past the threshold they are, so 10x stands out from 1x.
 */
export function rowEmphasis(value: number, largeValue: number): { large: boolean; alpha: number } {
  const large = largeValue > 0 && value >= largeValue;
  const overshoot = large ? Math.min(1, value / (largeValue * 5)) : 0;
  return { large, alpha: large ? 0.28 + 0.45 * overshoot : 0.1 };
}

/** Characters the Size and Total columns have room for: "0.00012345", "123,456.78". */
const SIZE_CHARS = 8;
const TOTAL_CHARS = 10;
/** Between two columns, and at both sides of a row (Tailwind gap-x-2 and px-2). */
const GAP_PX = 8;

/**
 * The columns of the tape: each gets a share by the characters it holds, so a
 * time with milliseconds never runs into the price. Total leaves first when
 * there is no room for all four: it is price times size. A width of 0 means
 * "not measured yet".
 */
export function tapeColumns(timeChars: number, priceChars: number, widthPx: number, charPx: number): { template: string; total: boolean } {
  const chars = [timeChars, priceChars, SIZE_CHARS, TOTAL_CHARS];
  const needs = chars.reduce((sum, n) => sum + n * charPx, 0) + (chars.length + 1) * GAP_PX;
  const total = widthPx <= 0 || widthPx >= needs;
  return { template: (total ? chars : chars.slice(0, 3)).map((n) => `minmax(0,${n}fr)`).join(' '), total };
}
