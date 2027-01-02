import { describe, expect, it } from 'vitest';
import type { BookLevel, Trade } from '@profitmaker/types/contract';
import { asUs } from '../lib/time';
import {
  HISTORY_CHECKPOINT_INTERVAL_US,
  HISTORY_MAX_CHECKPOINTS,
  HISTORY_MAX_DELTAS,
  HISTORY_MAX_LEVEL_CHANGES,
  HISTORY_MAX_LEVELS,
  HISTORY_MAX_TRADES,
  HISTORY_WINDOW_US,
  MarketHistory,
} from './history';
import { BookSide } from './structures';

const trade = (id: string, ts_us: number, price = 100): Trade => ({
  id,
  ts_us: asUs(ts_us),
  price,
  amount: 1,
  side: 'buy',
});

function applyRef(bids: BookSide, asks: BookSide, deltaBids: readonly BookLevel[], deltaAsks: readonly BookLevel[]) {
  for (const [p, a] of deltaBids) bids.set(p, a);
  for (const [p, a] of deltaAsks) asks.set(p, a);
}

describe('MarketHistory', () => {
  it('reconstructs bookAt(t) identically to the live book across snapshots, checkpoints, and same-timestamp deltas', () => {
    const h = new MarketHistory({ checkpointIntervalUs: 2_000, checkpointEveryDeltas: 2 });
    const refBids = new BookSide(true);
    const refAsks = new BookSide(false);
    const expected = new Map<number, { bids: BookLevel[]; asks: BookLevel[] }>();

    const initBids: BookLevel[] = [[100, 10], [99, 5]];
    const initAsks: BookLevel[] = [[101, 8], [102, 4]];
    refBids.replace(initBids);
    refAsks.replace(initAsks);
    h.recordBookSnapshot({ bids: initBids, asks: initAsks, ts_us: 1_000, ts_precision: 'ms', seq: 1 });
    expected.set(1_000, { bids: refBids.snapshot(), asks: refAsks.snapshot() });

    const steps: Array<{ ts: number; seq: number; b: BookLevel[]; a: BookLevel[] }> = [
      { ts: 1_000, seq: 2, b: [[100, 12]], a: [] }, // same ts as snapshot
      { ts: 1_500, seq: 3, b: [[98, 7]], a: [[101, 0], [103, 9]] }, // triggers checkpointEveryDeltas
      { ts: 2_500, seq: 4, b: [[99, 0]], a: [[102, 6]] },
      { ts: 4_000, seq: 5, b: [[100, 2]], a: [[104, 1]] }, // triggers checkpointIntervalUs
      { ts: 4_000, seq: 6, b: [[100, 5]], a: [[103, 0]] }, // same ts as checkpoint
      { ts: 5_000, seq: 7, b: [[97, 3]], a: [] },
    ];

    for (const s of steps) {
      applyRef(refBids, refAsks, s.b, s.a);
      expect(h.recordBookDelta({ bids: s.b, asks: s.a, ts_us: s.ts, ts_precision: 'ms', seq: s.seq }, { bids: refBids.levels, asks: refAsks.levels })).toBe(true);
      expected.set(s.ts, { bids: refBids.snapshot(), asks: refAsks.snapshot() });
    }

    for (const [ts, snap] of expected) {
      expect(h.bookAt(ts)).toEqual({ bids: snap.bids, asks: snap.asks, ts_us: ts, ts_precision: 'ms' });
    }
    // Between two moments returns the book from the earlier moment.
    expect(h.bookAt(2_000)).toEqual({ ...expected.get(1_500)!, ts_us: 1_500, ts_precision: 'ms' });
    // Before first moment returns null.
    expect(h.bookAt(999)).toBeNull();
    // After last moment returns null.
    expect(h.bookAt(5_001)).toBeNull();
    // Default checkpoint interval matches 5 seconds.
    expect(HISTORY_CHECKPOINT_INTERVAL_US).toBe(5_000_000);
  });

  it('marks a seq gap as a gap, starts a new stretch on the next snapshot, and returns null inside the gap', () => {
    const h = new MarketHistory();
    h.recordBookSnapshot({ bids: [[100, 1]], asks: [[101, 1]], ts_us: 1_000, ts_precision: 'ms', seq: 1 });
    expect(h.recordBookDelta({ bids: [[100, 2]], asks: [], ts_us: 2_000, ts_precision: 'ms', seq: 2 })).toBe(true);
    // Skipped seq 3 -> rejected and marks a gap.
    expect(h.recordBookDelta({ bids: [[100, 99]], asks: [], ts_us: 3_000, ts_precision: 'ms', seq: 4 })).toBe(false);
    // Fresh snapshot starts a new stretch.
    h.recordBookSnapshot({ bids: [[105, 3]], asks: [[106, 4]], ts_us: 5_000, ts_precision: 'ms', seq: 10 });

    const tl = h.timeline()!;
    expect(tl.gaps).toEqual([{ from_us: 2_000, to_us: 5_000 }]);
    expect(h.bookAt(2_000)?.bids).toEqual([[100, 2]]);
    expect(h.bookAt(3_500)).toBeNull(); // no invented data inside the gap
    expect(h.bookAt(5_000)?.bids).toEqual([[105, 3]]);
  });

  it('enforces the 10-minute window, delta count, level-change count, checkpoint count, and trade count caps', () => {
    const h = new MarketHistory({
      windowUs: 10_000,
      maxDeltas: 15,
      maxLevelChanges: 25,
      maxCheckpoints: 4,
      checkpointIntervalUs: 2_000,
      checkpointEveryDeltas: 5,
      maxLevels: 3,
      maxTrades: 5,
    });
    h.recordBookSnapshot(
      { bids: [[100, 1], [99, 1], [98, 1], [97, 1]], asks: [[101, 1], [102, 1], [103, 1], [104, 1]], ts_us: 0, ts_precision: 'ms', seq: 1 },
    );
    const liveBids = new BookSide(true);
    const liveAsks = new BookSide(false);
    liveBids.replace([[100, 1], [99, 1], [98, 1], [97, 1]]);
    liveAsks.replace([[101, 1], [102, 1], [103, 1], [104, 1]]);

    for (let i = 1; i <= 50; i++) {
      const ts = i * 1_000;
      const b: BookLevel[] = [[100, i], [99, i]];
      applyRef(liveBids, liveAsks, b, []);
      h.recordBookDelta({ bids: b, asks: [], ts_us: ts, ts_precision: 'ms', seq: i + 1 }, { bids: liveBids.levels, asks: liveAsks.levels });
    }
    const stats = h.stats();
    expect(stats.deltas).toBeLessThanOrEqual(15);
    expect(stats.levelChanges).toBeLessThanOrEqual(25);
    expect(stats.checkpoints).toBeLessThanOrEqual(4);
    expect(stats.end_us! - stats.start_us!).toBeLessThanOrEqual(10_000);
    // Max levels per side enforced on reconstructed snapshot.
    const latest = h.bookAt(stats.end_us!)!;
    expect(latest.bids.length).toBeLessThanOrEqual(3);
    expect(latest.asks.length).toBeLessThanOrEqual(3);

    // Trades capped by both window and count.
    h.recordTrades([trade('t1', 1_000), trade('t2', 2_000), trade('t3', 3_000), trade('t4', 12_000), trade('t5', 13_000), trade('t6', 14_000), trade('t7', 15_000), trade('t8', 16_000), trade('t9', 17_000)]);
    expect(h.tradesAt(20_000).map((t) => t.id)).toEqual(['t5', 't6', 't7', 't8', 't9']);
    expect(h.tradesAt(14_000).map((t) => t.id)).toEqual(['t5', 't6']);
  });

  it('stays within default memory-budget caps on a long high-volume series', () => {
    const h = new MarketHistory();
    const bids = new BookSide(true);
    const asks = new BookSide(false);
    bids.replace([[50_000, 1]]);
    asks.replace([[50_001, 1]]);
    h.recordBookSnapshot({ bids: bids.levels, asks: asks.levels, ts_us: 0, ts_precision: 'ms', seq: 1 });
    for (let i = 1; i <= 6_000; i++) {
      const ts = i * 200_000; // spans 20 minutes (> 10 min window) and > maxDeltas
      const db: BookLevel[] = [[50_000, i], [49_999, i], [49_998, i], [49_997, i], [49_996, i]];
      applyRef(bids, asks, db, []);
      h.recordBookDelta({ bids: db, asks: [], ts_us: ts, ts_precision: 'ms', seq: i + 1 }, { bids: bids.levels, asks: asks.levels });
    }
    const stats = h.stats();
    expect(stats.deltas).toBeLessThanOrEqual(HISTORY_MAX_DELTAS);
    expect(stats.levelChanges).toBeLessThanOrEqual(HISTORY_MAX_LEVEL_CHANGES);
    expect(stats.checkpoints).toBeLessThanOrEqual(HISTORY_MAX_CHECKPOINTS);
    expect(stats.end_us! - stats.start_us!).toBeLessThanOrEqual(HISTORY_WINDOW_US);
    expect(h.bookAt(stats.end_us!)!.bids.length).toBeLessThanOrEqual(HISTORY_MAX_LEVELS);
    expect(stats.trades).toBeLessThanOrEqual(HISTORY_MAX_TRADES);
  });

  it('supports prev/next timestamp navigation and clears completely', () => {
    const h = new MarketHistory();
    h.recordBookSnapshot({ bids: [[100, 1]], asks: [[101, 1]], ts_us: 100, ts_precision: 'ms', seq: 1 });
    h.recordBookDelta({ bids: [[100, 2]], asks: [], ts_us: 200, ts_precision: 'ms', seq: 2 });
    h.recordBookDelta({ bids: [[100, 3]], asks: [], ts_us: 300, ts_precision: 'ms', seq: 3 });

    expect(h.prevTimestamp(300)).toBe(200);
    expect(h.prevTimestamp(200)).toBe(100);
    expect(h.prevTimestamp(100)).toBeNull();
    expect(h.nextTimestamp(100)).toBe(200);
    expect(h.nextTimestamp(200)).toBe(300);
    expect(h.nextTimestamp(300)).toBeNull();

    h.clear();
    expect(h.stats()).toEqual({ stretches: 0, checkpoints: 0, deltas: 0, levelChanges: 0, trades: 0, gaps: 0, start_us: null, end_us: null });
    expect(h.timeline()).toBeNull();
    expect(h.bookAt(200)).toBeNull();
  });
});
