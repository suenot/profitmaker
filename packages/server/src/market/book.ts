import type { BookLevel, OrderBook, OrderBookDelta } from '@profitmaker/types/contract';

/** Levels per side the stream keeps and sends. */
export const STREAM_BOOK_DEPTH = 100;

/**
 * Changes between two sides of a book: new or changed levels with their new
 * amount, vanished levels with amount 0. Both sides are compared down to
 * `depth` levels, so a level that drops below the depth is removed.
 */
export function diffSide(prev: ReadonlyMap<number, number>, next: readonly BookLevel[]): BookLevel[] {
  const changes: BookLevel[] = [];
  const seen = new Set<number>();
  for (const [price, amount] of next) {
    if (amount === 0) continue;
    seen.add(price);
    if (prev.get(price) !== amount) changes.push([price, amount]);
  }
  for (const price of prev.keys()) if (!seen.has(price)) changes.push([price, 0]);
  return changes;
}

/**
 * Order book of one stream topic: turns full books from a provider into a
 * snapshot plus numbered deltas. seq starts at 0 with the first snapshot and
 * grows by 1 per delta; a provider switch restarts with a new snapshot at the
 * next seq, so a client never mixes levels of two sources.
 */
export class BookState {
  private bids = new Map<number, number>();
  private asks = new Map<number, number>();
  private last: OrderBook | null = null;
  private seqValue = -1;

  constructor(private readonly depth: number = STREAM_BOOK_DEPTH) {}

  get seq(): number {
    return this.seqValue;
  }

  /** The current book, or null before the first one. */
  snapshot(): OrderBook | null {
    return this.last;
  }

  /** Start over from `book` (first book, or a new provider). Returns the new seq. */
  reset(book: OrderBook): number {
    const trimmed = this.trim(book);
    this.bids = new Map(trimmed.bids.filter(([, a]) => a > 0));
    this.asks = new Map(trimmed.asks.filter(([, a]) => a > 0));
    this.last = trimmed;
    this.seqValue += 1;
    return this.seqValue;
  }

  /**
   * Apply the next full book. Returns the delta to send, or null when no
   * level changed. The first book needs {@link reset}.
   */
  apply(book: OrderBook): OrderBookDelta | null {
    if (this.last === null) throw new Error('BookState.apply before reset');
    const trimmed = this.trim(book);
    const bids = diffSide(this.bids, trimmed.bids);
    const asks = diffSide(this.asks, trimmed.asks);
    this.last = trimmed;
    if (bids.length === 0 && asks.length === 0) return null;
    this.bids = new Map(trimmed.bids.filter(([, a]) => a > 0));
    this.asks = new Map(trimmed.asks.filter(([, a]) => a > 0));
    this.seqValue += 1;
    return {
      exchange: book.exchange,
      market: book.market,
      symbol: book.symbol,
      ts_us: book.ts_us,
      ts_precision: book.ts_precision,
      seq: this.seqValue,
      bids,
      asks,
    };
  }

  private trim(book: OrderBook): OrderBook {
    const bids = book.bids.filter(([, a]) => a > 0).slice(0, this.depth);
    const asks = book.asks.filter(([, a]) => a > 0).slice(0, this.depth);
    return { ...book, bids, asks };
  }
}

/**
 * Apply a delta to a full book (the client side of the protocol, also used by
 * the remote provider). Bids stay highest first, asks lowest first.
 */
export function applyDelta(book: OrderBook, delta: OrderBookDelta, depth: number = STREAM_BOOK_DEPTH): OrderBook {
  const side = (current: readonly BookLevel[], changes: readonly BookLevel[], descending: boolean): BookLevel[] => {
    const map = new Map<number, number>(current);
    for (const [price, amount] of changes) {
      if (amount === 0) map.delete(price);
      else map.set(price, amount);
    }
    return [...map.entries()]
      .sort((a, b) => (descending ? b[0] - a[0] : a[0] - b[0]))
      .slice(0, depth);
  };
  return {
    ...book,
    ts_us: delta.ts_us,
    ts_precision: delta.ts_precision,
    bids: side(book.bids, delta.bids, true),
    asks: side(book.asks, delta.asks, false),
  };
}
