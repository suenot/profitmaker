import type { BookLevel, Trade } from '@profitmaker/types/contract';

/**
 * The heatmap's own history (React: HeatmapWidget): the exchange serves a
 * current book only, so every interval a slice of the top levels goes into a
 * ring, and the prints of the tape are kept apart from the shared tape, which
 * holds far fewer than a drawn window on a busy instrument. Times are µs.
 */

/** 500 ms × 240 slices is about two minutes of history. */
export const MAX_SLICES = 240;
/** Levels kept per side in a slice; deeper is noise at heatmap resolution. */
export const DEPTH_PER_SIDE = 40;
export const MAX_TRADES = 4000;

export interface HeatmapLevel {
  price: number;
  size: number;
  side: 'bid' | 'ask';
}

export interface HeatmapSlice {
  /** Our own clock, not the exchange's: columns are laid out on it. */
  time_us: number;
  mid: number;
  levels: HeatmapLevel[];
}

export interface HeatmapTrade {
  key: string;
  time_us: number;
  price: number;
  size: number;
  side: 'buy' | 'sell';
}

/** A slice of the book's top levels, or null while a side is empty. */
export function sliceOf(book: { bids: readonly BookLevel[]; asks: readonly BookLevel[] }, timeUs: number): HeatmapSlice | null {
  const bids = book.bids.slice(0, DEPTH_PER_SIDE);
  const asks = book.asks.slice(0, DEPTH_PER_SIDE);
  if (!bids.length || !asks.length) return null;
  return {
    time_us: timeUs,
    mid: (bids[0]![0] + asks[0]![0]) / 2,
    levels: [...bids.map(([price, size]) => ({ price, size, side: 'bid' as const })), ...asks.map(([price, size]) => ({ price, size, side: 'ask' as const }))],
  };
}

/** The slices with one more, at most MAX_SLICES. */
export function pushSlice(slices: readonly HeatmapSlice[], slice: HeatmapSlice): HeatmapSlice[] {
  const next = slices.length >= MAX_SLICES ? slices.slice(slices.length - MAX_SLICES + 1) : slices.slice();
  next.push(slice);
  return next;
}

/**
 * Folds the prints of the tape not seen yet into the heatmap's own tape,
 * oldest first, at most MAX_TRADES; `seen` forgets what the tape forgets, so
 * it stays bounded. Null when nothing is new.
 */
export function foldTrades(tape: readonly HeatmapTrade[], seen: Set<string>, trades: readonly Trade[]): { tape: HeatmapTrade[]; seen: Set<string> } | null {
  const fresh: HeatmapTrade[] = [];
  for (const t of trades) {
    if (!Number.isFinite(t.price) || !Number.isFinite(t.ts_us)) continue;
    const key = t.id || `${t.ts_us}:${t.price}:${t.amount}:${t.side}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push({ key, time_us: t.ts_us, price: t.price, size: t.amount ?? 0, side: t.side === 'sell' ? 'sell' : 'buy' });
  }
  if (!fresh.length) return null;
  const next = tape.concat(fresh).sort((a, b) => a.time_us - b.time_us);
  if (next.length <= MAX_TRADES) return { tape: next, seen };
  const trimmed = next.slice(next.length - MAX_TRADES);
  return { tape: trimmed, seen: new Set(trimmed.map((t) => t.key)) };
}

/** Decimals of the price axis for a mid price. */
export function heatmapDecimals(mid: number): number {
  if (!mid) return 2;
  if (mid >= 1000) return 1;
  if (mid >= 1) return 2;
  return 6;
}
