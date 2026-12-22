import { describe, expect, it } from 'vitest';
import { asTsUs, type BookLevel } from '@profitmaker/types/contract';
import { BookAssembler } from './book';
import type { WireMessage } from './wire';

const message = (update: 'snapshot' | 'delta', seq: number, bids: BookLevel[], asks: BookLevel[] = [], epoch = 'a'): WireMessage<'book'> => ({
  v: 1,
  venue: 'bybit',
  market: 'spot',
  symbol: 'BTCUSDT',
  epoch,
  seq,
  observed_at_us: asTsUs(seq),
  ts_us: asTsUs(seq),
  kind: 'book',
  data: { update, bids, asks },
});

describe('BookAssembler', () => {
  it('puts the deltas that came before the snapshot on top of it', () => {
    const book = new BookAssembler();
    expect(book.apply(message('delta', 10, [[99, 5]]))).toBe('same');
    expect(book.apply(message('delta', 11, [[100, 0]], [[101, 2]]))).toBe('same');
    expect(book.ready).toBe(false);
    expect(book.apply(message('snapshot', 10, [[100, 1], [99, 5]], [[102, 1]]))).toBe('changed');
    expect(book.levels()).toEqual({ bids: [[99, 5]], asks: [[101, 2], [102, 1]] });
  });

  it('asks for a snapshot after a gap and goes on from it', () => {
    const book = new BookAssembler();
    book.apply(message('snapshot', 1, [[100, 1]]));
    expect(book.apply(message('delta', 2, [[100, 2]]))).toBe('changed');
    expect(book.apply(message('delta', 4, [[100, 4]]))).toBe('gap');
    expect(book.apply(message('delta', 5, [[98, 1]]))).toBe('same');
    expect(book.apply(message('snapshot', 4, [[100, 4]]))).toBe('changed');
    expect(book.levels().bids).toEqual([[100, 4], [98, 1]]);
  });

  it('a snapshot that does not reach the waiting deltas is not enough', () => {
    const book = new BookAssembler();
    book.apply(message('delta', 9, [[100, 9]]));
    expect(book.apply(message('snapshot', 6, [[100, 6]]))).toBe('gap');
    expect(book.ready).toBe(false);
    expect(book.apply(message('snapshot', 8, [[100, 8]]))).toBe('changed');
    expect(book.levels().bids).toEqual([[100, 9]]);
  });

  it('another run of the edge is a gap, and its snapshot replaces the book', () => {
    const book = new BookAssembler();
    book.apply(message('snapshot', 50, [[100, 1]]));
    expect(book.apply(message('delta', 1, [[90, 1]], [], 'b'))).toBe('gap');
    expect(book.apply(message('snapshot', 1, [[90, 1]], [], 'b'))).toBe('changed');
    expect(book.levels().bids).toEqual([[90, 1]]);
  });

  it('an answer older than the book changes nothing', () => {
    const book = new BookAssembler();
    book.apply(message('snapshot', 5, [[100, 5]]));
    book.apply(message('delta', 6, [[100, 6]]));
    expect(book.apply(message('snapshot', 5, [[100, 5]]))).toBe('same');
    expect(book.apply(message('delta', 6, [[100, 1]]))).toBe('same');
    expect(book.levels().bids).toEqual([[100, 6]]);
  });
});
