import type { Trade } from '@profitmaker/types';
import type { TradesFilters, TradesSortBy, TradesSortOrder } from '../../store/tradesWidgetStore';

export interface TradesViewOptions {
  filters: TradesFilters;
  sortBy: TradesSortBy;
  sortOrder: TradesSortOrder;
  mergeSamePrice: boolean;
  /** Rows to show; 0 or less shows all. */
  limit: number;
}

/** A drawer bound as a number, or null when it is empty or not a number. */
function parseBound(value: string): number | null {
  if (!value.trim()) return null;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Where the newest print sits in the tape: top for newest-first, bottom for
 * oldest-first, null when the tape is ordered by price or size.
 */
export function newestEdge(sortBy: TradesSortBy, sortOrder: TradesSortOrder): 'top' | 'bottom' | null {
  if (sortBy !== 'timestamp') return null;
  return sortOrder === 'desc' ? 'top' : 'bottom';
}

/** The latest print in the list, whatever order the list is in. */
export function newestTrade(trades: readonly Trade[]): Trade | undefined {
  let newest: Trade | undefined;
  for (const trade of trades) {
    if (!newest || trade.timestamp > newest.timestamp) newest = trade;
  }
  return newest;
}

/** Filter, sort, merge and cap the raw prints the way the drawer settings say. */
export function processTrades(raw: readonly Trade[], options: TradesViewOptions): Trade[] {
  const { filters, sortBy, sortOrder, mergeSamePrice, limit } = options;
  const minPrice = parseBound(filters.minPrice);
  const maxPrice = parseBound(filters.maxPrice);
  const minAmount = parseBound(filters.minAmount);
  const maxAmount = parseBound(filters.maxAmount);

  let rows = raw.filter(trade =>
    (filters.side === 'all' || trade.side === filters.side) &&
    (minPrice === null || trade.price >= minPrice) &&
    (maxPrice === null || trade.price <= maxPrice) &&
    (minAmount === null || trade.amount >= minAmount) &&
    (maxAmount === null || trade.amount <= maxAmount)
  );

  rows.sort((a, b) => {
    const comparison = sortBy === 'price'
      ? a.price - b.price
      : sortBy === 'amount'
        ? a.amount - b.amount
        : a.timestamp - b.timestamp;
    return sortOrder === 'asc' ? comparison : -comparison;
  });

  // Merge consecutive prints at one price and side. Exchanges split a single
  // aggressive order into one print per resting order it consumed, so a 40-BTC
  // sweep can arrive as thirty rows — merging restores the order the trader
  // actually sent, which is what the tape is being read for.
  if (mergeSamePrice && rows.length > 1) {
    const merged: Trade[] = [];
    for (const trade of rows) {
      const prev = merged[merged.length - 1];
      if (prev && prev.price === trade.price && prev.side === trade.side) {
        merged[merged.length - 1] = {
          ...prev,
          amount: prev.amount + trade.amount,
          // Keep the newest timestamp so the row stays where the eye expects.
          timestamp: Math.max(prev.timestamp, trade.timestamp),
        };
      } else {
        merged.push({ ...trade });
      }
    }
    rows = merged;
  }

  // Cap the rows. An oldest-first tape keeps its newest end, so the cap drops
  // old prints, not the ones that just arrived.
  if (limit > 0 && rows.length > limit) {
    rows = newestEdge(sortBy, sortOrder) === 'bottom' ? rows.slice(-limit) : rows.slice(0, limit);
  }

  return rows;
}
