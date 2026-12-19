import { describe, expect, it } from 'vitest';
import { asTsUs, type BookLevel, type OrderBook } from '@profitmaker/types/contract';
import { applyDelta, BookState, diffSide } from './book';

const book = (bids: BookLevel[], asks: BookLevel[], ts = 1): OrderBook => ({
  exchange: 'binance',
  market: 'spot',
  symbol: 'BTC/USDT',
  ts_us: asTsUs(ts * 1000),
  ts_precision: 'ms',
  bids,
  asks,
});

describe('diffSide', () => {
  it.each([
    ['nothing changed', [[1, 1]], [[1, 1]], []],
    ['amount changed', [[1, 1]], [[1, 2]], [[1, 2]]],
    ['level added', [[1, 1]], [[1, 1], [2, 3]], [[2, 3]]],
    ['level removed', [[1, 1], [2, 3]], [[1, 1]], [[2, 0]]],
    ['zero in next is a removal', [[1, 1]], [[1, 0]], [[1, 0]]],
  ] as Array<[string, BookLevel[], BookLevel[], BookLevel[]]>)('%s', (_name, prev, next, changes) => {
    expect(diffSide(new Map(prev), next)).toEqual(changes);
  });
});

describe('BookState', () => {
  it('snapshot at seq 0, then a delta per change, none when nothing changed', () => {
    const state = new BookState();
    expect(state.reset(book([[100, 1]], [[101, 1]]))).toBe(0);
    expect(state.apply(book([[100, 1]], [[101, 1]]))).toBeNull();
    const delta = state.apply(book([[100, 2]], [[101, 1], [102, 5]], 2))!;
    expect(delta).toMatchObject({ seq: 1, bids: [[100, 2]], asks: [[102, 5]], ts_us: 2000 });
    expect(state.seq).toBe(1);
  });

  it('a level pushed below the depth is removed', () => {
    const state = new BookState(2);
    state.reset(book([[100, 1], [99, 1]], []));
    const delta = state.apply(book([[101, 1], [100, 1], [99, 1]], []))!;
    expect(delta.bids).toEqual([[101, 1], [99, 0]]);
  });

  it('a reset after a provider switch continues the seq', () => {
    const state = new BookState();
    state.reset(book([[1, 1]], []));
    state.apply(book([[1, 2]], []));
    expect(state.reset(book([[5, 5]], []))).toBe(2);
    expect(state.snapshot()!.bids).toEqual([[5, 5]]);
  });

  it('a client that applies the deltas ends with the server book', () => {
    const state = new BookState(5);
    const first = book([[10, 1], [9, 1], [8, 1]], [[11, 1], [12, 1]]);
    state.reset(first);
    let client = state.snapshot()!;
    const steps = [
      book([[10, 2], [9, 1], [7, 4]], [[11, 1], [12, 1], [13, 2]], 2),
      book([[10.5, 1], [10, 2], [7, 4]], [[12, 1], [13, 2]], 3),
      book([[10.5, 1], [10, 2], [7, 4]], [[12, 1], [13, 2]], 4),
    ];
    for (const next of steps) {
      const delta = state.apply(next);
      if (delta) client = applyDelta(client, delta, 5);
    }
    expect(client.bids).toEqual(state.snapshot()!.bids);
    expect(client.asks).toEqual(state.snapshot()!.asks);
  });
});
