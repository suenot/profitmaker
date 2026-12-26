import { describe, expect, it } from 'vitest';
import type { BookLevel, ConditionalOrder, Order, Trade } from '@profitmaker/types/contract';
import { PrintWindow, askIndex, autoMultiplier, bidIndex, buildLadder, levelIndex, midIndex, priceAt, stepMultiplier } from './ladder';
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

  it('accepts older history that arrives after a live print', () => {
    const history = Array.from({ length: 500 }, (_, i) => trade(100, 1, 'buy', i * 200_000));
    const live = trade(100, 1, 'buy', 100_000_000);

    const liveFirst = new PrintWindow();
    liveFirst.ingest([live]);
    const late = liveFirst.ingest([...history, live]);
    const historyFirst = new PrintWindow();
    historyFirst.ingest(history);
    const ordered = historyFirst.ingest([live]);
    expect(late.length).toBe(501);
    expect(late.map((t) => t.id)).toEqual(ordered.map((t) => t.id));
    expect(liveFirst.firstIndex).toBe(0);
    expect(historyFirst.firstIndex).toBe(0);

    const cappedLive = new PrintWindow(Infinity, 7);
    cappedLive.ingest([live]);
    const cappedLate = cappedLive.ingest([...history, live]);
    const cappedHistory = new PrintWindow(Infinity, 7);
    cappedHistory.ingest(history);
    const cappedOrdered = cappedHistory.ingest([live]);
    expect(cappedLate.length).toBe(7);
    expect(cappedLate.map((t) => t.id)).toEqual(cappedOrdered.map((t) => t.id));
    expect(cappedLive.firstIndex).toBe(494);
    expect(cappedHistory.firstIndex).toBe(494);
  });

  it('adds a late page of older prints once, including prints at the same time', () => {
    const at = (id: string, ts_us: number) => ({ id, price: 100, amount: 1, side: 'buy', ts_us }) as Trade;
    const w = new PrintWindow();
    w.ingest([at('same-b', 9_000), at('live', 10_000)]);
    const page = [at('same-a', 9_000), at('same-b', 9_000), at('older-1', 8_000), at('older-1', 8_000), at('older-2', 8_000)];
    const out = w.ingest(page);
    expect(out.map((t) => t.id)).toEqual(['older-1', 'older-2', 'same-a', 'same-b', 'live']);
    expect(w.ingest(page).map((t) => t.id)).toEqual(['older-1', 'older-2', 'same-a', 'same-b', 'live']);
    expect(w.firstIndex).toBe(0);

    const capped = new PrintWindow(Infinity, 3);
    capped.ingest([at('live', 10_000)]);
    const lateCapped = [at('old-3', 9_000), at('old-1', 8_000), at('old-2', 9_000)];
    expect(capped.ingest(lateCapped).map((t) => t.id)).toEqual(['old-2', 'old-3', 'live']);
    expect(capped.firstIndex).toBe(1);
    expect(capped.ingest(lateCapped).map((t) => t.id)).toEqual(['old-2', 'old-3', 'live']);
    expect(capped.firstIndex).toBe(1);
  });

  it('remembers a gap of the tape as long as it has prints from before it', () => {
    const at = (s: number) => trade(100, 1, 'buy', s * 1_000_000);
    const gap = { from_us: 2_000_000, to_us: 9_000_000 };
    const w = new PrintWindow(20_000_000);
    w.ingest([at(1), at(2), at(9)], [gap]);
    expect(w.gaps).toEqual([gap]);
    // The shared tape moved on and forgot it.
    w.ingest([at(9), at(10), at(15)], []);
    expect(w.gaps).toEqual([gap]);
    // The prints were found after all.
    w.ingest([at(2), at(5), at(9), at(10)], []);
    expect(w.gaps).toEqual([]);
    w.ingest([at(10), at(18)], [{ from_us: 10_000_000, to_us: 18_000_000 }]);
    w.ingest([at(45)], []);
    expect(w.gaps).toEqual([]);
  });

  it('reads its config with defaults for bad values', () => {
    expect(readDomConfig({ quantity: -1, stepMultiplier: 3, rowHeight: 50 })).toEqual({ quantity: 0.001, stepMultiplier: null, rowHeight: 20 });
    expect(readDomConfig({ quantity: 0.5, stepMultiplier: 25, rowHeight: 16 })).toEqual({ quantity: 0.5, stepMultiplier: 25, rowHeight: 16 });
  });

  it('rounds a conditional level by its direction, snapping only float noise', () => {
    expect(levelIndex(100000.00001, 1, true)).toBe(100001);
    expect(levelIndex(100000.00001, 1, false)).toBe(100000);
    expect(levelIndex(100.3, 0.1, true)).toBe(1003);
    expect(levelIndex(100.3, 0.1, false)).toBe(1003);
  });

  it('puts conditional orders on the row they fire at, on the side of the order they place', () => {
    const cond = (o: Partial<ConditionalOrder> = {}): ConditionalOrder => ({
      id: 'c1', account_id: 'a1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 0.5, kind: 'stop_loss', when: 'below',
      trigger_price: 96.4, trail_percent: null, trail_amount: null, peak_price: null, order_type: 'market', limit_price: null, reduce_only: false,
      oco_group: null, status: 'active', order_id: null, message: null, created_ts_us: 0, updated_ts_us: 0, fired_ts_us: null, ...o,
    });
    const l = buildLadder({
      bids: [[99, 1]],
      asks: [[101, 1]],
      orders: [],
      trades: [{ price: 104, amount: 1, side: 'buy', ts_us: 1 } as Trade],
      conditionals: [
        cond({ id: 'sl', trigger_price: 95 }),
        cond({ id: 'tp', kind: 'take_profit', when: 'above', trigger_price: 95 }),
        cond({ id: 'ts', kind: 'trailing_stop', trigger_price: null, trail_amount: 2, peak_price: 100 }),
        cond({ id: 'entry', side: 'buy', kind: 'trigger', when: 'above', trigger_price: 103 }),
        cond({ id: 'done', status: 'placed', trigger_price: 97 }),
        cond({ id: 'oco1', kind: 'take_profit', when: 'above', trigger_price: 96.5, oco_group: 'g1' }),
        cond({ id: 'oco2', trigger_price: 97, oco_group: 'g1' }),
      ],
      step: 1,
      center: 100,
      count: 15,
    });
    const at = (p: number) => l.rows.find((r) => r.price === p)!;
    expect(at(95).condSell).toMatchObject({ size: 1, tag: 'SL/TP' });
    expect(at(95).condSell!.orders.map((o) => o.id)).toEqual(['sl', 'tp']);
    // A trailing stop sits at its level behind the server's best price: 100 - 2.
    expect(at(98).condSell?.tag).toBe('TS');
    expect(at(103).condBuy).toMatchObject({ size: 0.5, tag: 'STP' });
    // One OCO group on one row counts once; a take profit at 96.5 rounds up to 97, a stop loss at 97 stays.
    expect(at(97).condSell).toMatchObject({ size: 0.5, tag: 'TP/SL' });
    expect(at(96).condSell).toBeUndefined();
    expect(at(99).condBuy).toBeUndefined();
  });
});
