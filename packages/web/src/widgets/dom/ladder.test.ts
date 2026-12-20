import { describe, expect, it } from 'vitest';
import type { BookLevel, Order, Trade } from '@profitmaker/types/contract';
import { PrintWindow, askIndex, autoMultiplier, bidIndex, buildLadder, midIndex, priceAt, stepMultiplier } from './ladder';
import { readDomConfig } from './config';

const order = (o: Partial<Order>) => ({ id: 'o', side: 'buy', status: 'open', price: 100, amount: 1, filled: 0, remaining: null, ...o }) as Order;
const trade = (price: number, amount: number, side: 'buy' | 'sell', ts_us: number) => ({ id: String(ts_us), price, amount, side, ts_us }) as Trade;

describe('DOM ladder model', () => {
  it('groups bids down and asks up on a fixed grid of readable prices', () => {
    const bids: BookLevel[] = [[100.4, 1], [100.1, 2], [99.6, 3]];
    const asks: BookLevel[] = [[100.6, 1], [101.0, 4]];
    const l = buildLadder({ bids, asks, orders: [], trades: [], step: 0.5, center: midIndex(bids, asks, 0.5)!, count: 6 });
    // Mid 100.5 is row 201; six rows put it third from the top.
    expect(l.rows.map((r) => r.price)).toEqual([101.5, 101, 100.5, 100, 99.5, 99]);
    const at = (p: number) => l.rows.find((r) => r.price === p)!;
    expect(at(100)).toMatchObject({ bid: 3, ask: 0 });
    expect(at(99.5)).toMatchObject({ bid: 3 });
    expect(at(101)).toMatchObject({ ask: 5 });
    expect(l.bestBid).toBe(200);
    expect(l.bestAsk).toBe(202);
    expect(l.maxSize).toBe(5);
  });

  it('puts own orders and prints on their rows', () => {
    const l = buildLadder({
      bids: [[99, 1]],
      asks: [[101, 1]],
      orders: [
        order({ id: 'b1', price: 99.3, amount: 2, filled: 0.5 }),
        order({ id: 'b2', price: 99.9, remaining: 1 }),
        order({ id: 's1', side: 'sell', price: 100.2, remaining: 3 }),
        order({ id: 'x', status: 'closed', price: 99 }),
      ],
      trades: [trade(100.2, 9, 'buy', 1), trade(100.2, 1, 'buy', 200_000_000), trade(99.8, 2, 'sell', 200_000_001)],
      step: 1,
      center: 100,
      count: 5,
    });
    const at = (p: number) => l.rows.find((r) => r.price === p)!;
    expect(at(99)).toMatchObject({ myBid: 2.5, myBidIds: ['b1', 'b2'] });
    expect(at(101)).toMatchObject({ myAsk: 3, myAskIds: ['s1'], traded: 1 });
    // The print of 9 is older than the window; the taker sell lands on the bid's row.
    expect(at(99).traded).toBe(2);
    expect(l.last).toBe(99);
  });

  it('picks a grouping from the gaps of the top of the book', () => {
    const sparse: BookLevel[] = [[100, 1], [98.2, 1], [96.4, 1], [94.6, 1]];
    expect(autoMultiplier(0.1, sparse, [])).toBe(25);
    expect(autoMultiplier(0.01, [[100, 1], [99.99, 1], [99.98, 1]], [[100.01, 1]])).toBe(1);
    expect(autoMultiplier(0.01, [], [])).toBe(1);
    expect(stepMultiplier(25, 1)).toBe(50);
    expect(stepMultiplier(1, -1)).toBe(1);
    expect(stepMultiplier(3, -1)).toBe(2);
    expect(priceAt(3, 0.1)).toBe(0.3);
  });

  it('puts a price on its own row despite float noise in the ratio', () => {
    expect(bidIndex(1000, 0.00001)).toBe(100_000_000);
    expect(askIndex(1000, 0.00001)).toBe(100_000_000);
    expect(bidIndex(100.3, 0.1)).toBe(1003);
    expect(askIndex(100.31, 0.1)).toBe(1004);
    expect(bidIndex(100.39, 0.1)).toBe(1003);
  });

  it('keeps every print of the window, past what the shared tape holds', () => {
    const w = new PrintWindow();
    const tape = (from: number, n: number) => Array.from({ length: n }, (_, i) => trade(100, 1, 'buy', (from + i) * 1000));
    w.ingest(tape(0, 1000));
    // The shared tape moved on: it holds only the last 1000 prints, all of them new.
    const out = w.ingest(tape(1000, 1000));
    expect(out.length).toBe(2000);
    // A snapshot seen again adds nothing; prints older than two minutes before the newest go.
    expect(w.ingest(tape(1000, 1000)).length).toBe(2000);
    expect(w.ingest([trade(100, 1, 'buy', 121_000_000)]).at(-1)!.ts_us).toBe(121_000_000);
    expect(w.ingest([])[0]!.ts_us).toBe(1_000_000);
  });

  it('reads its config with defaults for bad values', () => {
    expect(readDomConfig({ quantity: -1, stepMultiplier: 3, rowHeight: 50 })).toEqual({ quantity: 0.001, stepMultiplier: null, rowHeight: 20 });
    expect(readDomConfig({ quantity: 0.5, stepMultiplier: 25, rowHeight: 16 })).toEqual({ quantity: 0.5, stepMultiplier: 25, rowHeight: 16 });
  });
});
