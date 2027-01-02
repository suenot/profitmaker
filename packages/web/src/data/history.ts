import type { BookLevel, Trade, TsPrecision } from '@profitmaker/types/contract';
import type { BookView } from './client';
import { BookSide } from './structures';

/**
 * Bounded in-memory history recorder for one order book or trades market.
 *
 * Worst-case memory per open market (at default limits):
 * - Up to 128 book checkpoints x 2 sides x 200 levels x ~32 bytes ≈ 1.6 MB
 *   (plus array overhead, ~2.5 MB)
 * - Up to 5,000 delta records (~0.5 MB) and 25,000 [price, amount] delta tuples
 *   (~1.2 MB)
 * - Up to 5,000 trade records (~0.8 MB) and id set (~0.3 MB)
 * Total upper bound ≈ 5.3 MB per open market, freed via clear() when the last
 * widget subscribed to that market closes.
 */

export const HISTORY_WINDOW_US = 10 * 60 * 1_000_000;
export const HISTORY_MAX_DELTAS = 5_000;
export const HISTORY_MAX_LEVEL_CHANGES = 25_000;
export const HISTORY_MAX_CHECKPOINTS = 128;
export const HISTORY_CHECKPOINT_INTERVAL_US = 5_000_000;
export const HISTORY_CHECKPOINT_EVERY_DELTAS = 200;
export const HISTORY_MAX_LEVELS = 200;
export const HISTORY_MAX_TRADES = 5_000;

export interface HistoryOptions {
  windowUs?: number;
  maxDeltas?: number;
  maxLevelChanges?: number;
  maxCheckpoints?: number;
  checkpointIntervalUs?: number;
  checkpointEveryDeltas?: number;
  maxLevels?: number;
  maxTrades?: number;
}

export interface HistoryGap {
  from_us: number;
  to_us: number;
}

export interface HistoryBookSnapshot {
  bids: readonly BookLevel[];
  asks: readonly BookLevel[];
  ts_us: number;
  ts_precision: TsPrecision;
  seq: number | null;
}

export interface HistoryBookDelta {
  bids: readonly BookLevel[];
  asks: readonly BookLevel[];
  ts_us: number;
  ts_precision: TsPrecision;
  seq: number | null;
}

export interface HistoryTimeline {
  start_us: number;
  end_us: number;
  timestamps: number[];
  gaps: HistoryGap[];
  count: number;
}

export interface HistoryStats {
  stretches: number;
  checkpoints: number;
  deltas: number;
  levelChanges: number;
  trades: number;
  gaps: number;
  start_us: number | null;
  end_us: number | null;
}

interface Checkpoint {
  order: number;
  ts_us: number;
  ts_precision: TsPrecision;
  seq: number | null;
  bids: BookLevel[];
  asks: BookLevel[];
}

interface DeltaEntry {
  order: number;
  ts_us: number;
  ts_precision: TsPrecision;
  seq: number | null;
  bids: BookLevel[];
  asks: BookLevel[];
  changeCount: number;
}

interface Stretch {
  start_us: number;
  end_us: number;
  lastSeq: number | null;
  deltasSinceCheckpoint: number;
  checkpoints: Checkpoint[];
  deltas: DeltaEntry[];
}

const cloneLevels = (levels: readonly BookLevel[], maxLevels: number): BookLevel[] => {
  const n = Math.min(levels.length, maxLevels);
  const out: BookLevel[] = [];
  for (let i = 0; i < n; i++) out.push([levels[i]![0], levels[i]![1]]);
  return out;
};

const applyDeltaInto = (bids: BookSide, asks: BookSide, delta: Pick<DeltaEntry, 'bids' | 'asks'>) => {
  for (const [p, a] of delta.bids) bids.set(p, a);
  for (const [p, a] of delta.asks) asks.set(p, a);
};

function makeSide(descending: boolean, levels: readonly BookLevel[]): BookSide {
  const side = new BookSide(descending);
  side.replace(levels);
  return side;
}

export class MarketHistory {
  private readonly windowUs: number;
  private readonly maxDeltas: number;
  private readonly maxLevelChanges: number;
  private readonly maxCheckpoints: number;
  private readonly checkpointIntervalUs: number;
  private readonly checkpointEveryDeltas: number;
  private readonly maxLevels: number;
  private readonly maxTrades: number;

  private nextOrder = 1;
  private stretches: Stretch[] = [];
  private gaps: HistoryGap[] = [];
  private pendingGap = false;
  private totalCheckpoints = 0;
  private totalDeltas = 0;
  private totalLevelChanges = 0;

  private trades: Trade[] = [];
  private tradeIds = new Set<string>();
  private tradeGaps: HistoryGap[] = [];
  private pendingTradeGapFrom: number | null = null;

  private timelineCache: HistoryTimeline | null = null;

  constructor(opts: HistoryOptions = {}) {
    this.windowUs = opts.windowUs ?? HISTORY_WINDOW_US;
    this.maxDeltas = opts.maxDeltas ?? HISTORY_MAX_DELTAS;
    this.maxLevelChanges = opts.maxLevelChanges ?? HISTORY_MAX_LEVEL_CHANGES;
    this.maxCheckpoints = opts.maxCheckpoints ?? HISTORY_MAX_CHECKPOINTS;
    this.checkpointIntervalUs = opts.checkpointIntervalUs ?? HISTORY_CHECKPOINT_INTERVAL_US;
    this.checkpointEveryDeltas = opts.checkpointEveryDeltas ?? HISTORY_CHECKPOINT_EVERY_DELTAS;
    this.maxLevels = opts.maxLevels ?? HISTORY_MAX_LEVELS;
    this.maxTrades = opts.maxTrades ?? HISTORY_MAX_TRADES;
  }

  /** Marks a discontinuity (seq gap, stream drop, provider switch) before the next snapshot or trade. */
  markGap(): void {
    if (this.stretches.length > 0) this.pendingGap = true;
    const lastTrade = this.trades.at(-1);
    if (lastTrade && this.pendingTradeGapFrom === null) this.pendingTradeGapFrom = lastTrade.ts_us;
  }

  /** Records a full order book snapshot. Starts a new stretch after a gap or when requested. */
  recordBookSnapshot(snap: HistoryBookSnapshot, opts: { newStretch?: boolean } = {}): void {
    const ts_us = Math.trunc(snap.ts_us);
    const prev = this.stretches.at(-1);
    const startsNew = !prev || this.pendingGap || opts.newStretch === true || ts_us < prev.end_us;
    const cp: Checkpoint = {
      order: this.nextOrder++,
      ts_us,
      ts_precision: snap.ts_precision,
      seq: snap.seq,
      bids: cloneLevels(snap.bids, this.maxLevels),
      asks: cloneLevels(snap.asks, this.maxLevels),
    };
    if (startsNew) {
      if (prev && (this.pendingGap || opts.newStretch === true || ts_us < prev.end_us)) {
        this.gaps.push({ from_us: Math.min(prev.end_us, ts_us), to_us: Math.max(prev.end_us, ts_us) });
      }
      this.pendingGap = false;
      this.stretches.push({
        start_us: ts_us,
        end_us: ts_us,
        lastSeq: snap.seq,
        deltasSinceCheckpoint: 0,
        checkpoints: [cp],
        deltas: [],
      });
      this.totalCheckpoints++;
    } else {
      prev.checkpoints.push(cp);
      prev.end_us = ts_us;
      prev.lastSeq = snap.seq;
      prev.deltasSinceCheckpoint = 0;
      this.totalCheckpoints++;
    }
    this.timelineCache = null;
    this.pruneBooks(ts_us);
  }

  /**
   * Records a book delta. Returns false when ignored (before first snapshot,
   * seq discontinuity, or single delta larger than maxLevelChanges).
   * Pass `after` (the live book after applying this delta) so periodic
   * checkpoints stay cheap.
   */
  recordBookDelta(delta: HistoryBookDelta, after?: { bids: readonly BookLevel[]; asks: readonly BookLevel[] }): boolean {
    const stretch = this.stretches.at(-1);
    if (!stretch || this.pendingGap) return false;
    const ts_us = Math.trunc(delta.ts_us);
    if (delta.seq !== null && stretch.lastSeq !== null && delta.seq !== stretch.lastSeq + 1) {
      this.markGap();
      return false;
    }
    if (ts_us < stretch.end_us) {
      this.markGap();
      return false;
    }
    const changeCount = delta.bids.length + delta.asks.length;
    if (changeCount > this.maxLevelChanges) {
      this.markGap();
      return false;
    }
    const order = this.nextOrder++;
    const entry: DeltaEntry = {
      order,
      ts_us,
      ts_precision: delta.ts_precision,
      seq: delta.seq,
      bids: delta.bids.map(([p, a]) => [p, a]),
      asks: delta.asks.map(([p, a]) => [p, a]),
      changeCount,
    };
    stretch.deltas.push(entry);
    stretch.end_us = ts_us;
    stretch.lastSeq = delta.seq;
    stretch.deltasSinceCheckpoint++;
    this.totalDeltas++;
    this.totalLevelChanges += changeCount;

    const lastCp = stretch.checkpoints.at(-1)!;
    const needsCheckpoint =
      after !== undefined && (ts_us - lastCp.ts_us >= this.checkpointIntervalUs || stretch.deltasSinceCheckpoint >= this.checkpointEveryDeltas);
    if (needsCheckpoint) {
      stretch.checkpoints.push({
        order,
        ts_us,
        ts_precision: delta.ts_precision,
        seq: delta.seq,
        bids: cloneLevels(after.bids, this.maxLevels),
        asks: cloneLevels(after.asks, this.maxLevels),
      });
      stretch.deltasSinceCheckpoint = 0;
      this.totalCheckpoints++;
    }

    this.timelineCache = null;
    this.pruneBooks(ts_us);
    return true;
  }

  /** Records trades in time order, deduping by id and enforcing time/count bounds. */
  recordTrades(incoming: readonly Trade[]): void {
    if (incoming.length === 0) return;
    let added = false;
    let firstAddedTs = Infinity;
    for (const t of incoming) {
      if (this.tradeIds.has(t.id)) continue;
      this.tradeIds.add(t.id);
      this.trades.push(t);
      if (t.ts_us < firstAddedTs) firstAddedTs = t.ts_us;
      added = true;
    }
    if (!added) return;
    if (this.pendingTradeGapFrom !== null && Number.isFinite(firstAddedTs) && firstAddedTs >= this.pendingTradeGapFrom) {
      this.tradeGaps.push({ from_us: this.pendingTradeGapFrom, to_us: firstAddedTs });
      this.pendingTradeGapFrom = null;
    }
    // Keep sorted by ts_us when late history arrives out of order.
    let sorted = true;
    for (let i = 1; i < this.trades.length; i++) {
      if (this.trades[i]!.ts_us < this.trades[i - 1]!.ts_us) {
        sorted = false;
        break;
      }
    }
    if (!sorted) this.trades.sort((a, b) => a.ts_us - b.ts_us);
    this.pruneTrades();
    this.timelineCache = null;
  }

  /** Reconstructs the book exactly as it was at `ts_us`. Returns null inside a gap or before the first kept moment. */
  bookAt(ts_us: number): BookView | null {
    const target = Math.trunc(ts_us);
    let stretch: Stretch | undefined;
    for (let i = this.stretches.length - 1; i >= 0; i--) {
      const s = this.stretches[i]!;
      if (target >= s.start_us && target <= s.end_us) {
        stretch = s;
        break;
      }
    }
    if (!stretch) return null;

    // Pick the last checkpoint with cp.ts_us <= target.
    let lo = 0;
    let hi = stretch.checkpoints.length - 1;
    let cpIdx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (stretch.checkpoints[mid]!.ts_us <= target) {
        cpIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const cp = stretch.checkpoints[cpIdx]!;
    const bids = makeSide(true, cp.bids);
    const asks = makeSide(false, cp.asks);
    let lastTs = cp.ts_us;
    let lastPrecision = cp.ts_precision;

    // Find the first delta with order > cp.order.
    let dStart = 0;
    let dHi = stretch.deltas.length;
    while (dStart < dHi) {
      const mid = (dStart + dHi) >>> 1;
      if (stretch.deltas[mid]!.order <= cp.order) dStart = mid + 1;
      else dHi = mid;
    }
    for (let i = dStart; i < stretch.deltas.length; i++) {
      const d = stretch.deltas[i]!;
      if (d.ts_us > target) break;
      applyDeltaInto(bids, asks, d);
      lastTs = d.ts_us;
      lastPrecision = d.ts_precision;
    }
    return { bids: bids.snapshot(this.maxLevels), asks: asks.snapshot(this.maxLevels), ts_us: lastTs, ts_precision: lastPrecision };
  }

  /** All kept trades with `ts_us <= target`, oldest first. */
  tradesAt(ts_us: number): Trade[] {
    const target = Math.trunc(ts_us);
    let lo = 0;
    let hi = this.trades.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.trades[mid]!.ts_us <= target) lo = mid + 1;
      else hi = mid;
    }
    return this.trades.slice(0, lo);
  }

  /** Recorded stream gaps, oldest first. */
  getGaps(): HistoryGap[] {
    return [...this.gaps, ...this.tradeGaps].sort((a, b) => a.from_us - b.from_us);
  }

  /** Slider bounds, unique sorted timestamps, and recorded gaps; null when nothing has been recorded yet. */
  timeline(): HistoryTimeline | null {
    if (this.timelineCache) return this.timelineCache;
    const raw: number[] = [];
    let count = 0;
    for (const s of this.stretches) {
      for (const cp of s.checkpoints) {
        raw.push(cp.ts_us);
        count++;
      }
      for (const d of s.deltas) {
        raw.push(d.ts_us);
        count++;
      }
    }
    for (const t of this.trades) {
      raw.push(t.ts_us);
      count++;
    }
    if (raw.length === 0) return null;
    raw.sort((a, b) => a - b);
    const timestamps: number[] = [raw[0]!];
    for (let i = 1; i < raw.length; i++) {
      if (raw[i] !== raw[i - 1]) timestamps.push(raw[i]!);
    }
    const result: HistoryTimeline = {
      start_us: timestamps[0]!,
      end_us: timestamps[timestamps.length - 1]!,
      timestamps,
      gaps: this.getGaps(),
      count,
    };
    this.timelineCache = result;
    return result;
  }

  /** Previous recorded timestamp strictly before `ts_us`, or null at the beginning. */
  prevTimestamp(ts_us: number): number | null {
    const tl = this.timeline();
    if (!tl) return null;
    const ts = tl.timestamps;
    let lo = 0;
    let hi = ts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ts[mid]! < ts_us) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? ts[lo - 1]! : null;
  }

  /** Next recorded timestamp strictly after `ts_us`, or null when already at the end (return to live). */
  nextTimestamp(ts_us: number): number | null {
    const tl = this.timeline();
    if (!tl) return null;
    const ts = tl.timestamps;
    let lo = 0;
    let hi = ts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ts[mid]! <= ts_us) lo = mid + 1;
      else hi = mid;
    }
    return lo < ts.length ? ts[lo]! : null;
  }

  /** Current counts for diagnostics and memory-bound tests. */
  stats(): HistoryStats {
    const tl = this.timeline();
    return {
      stretches: this.stretches.length,
      checkpoints: this.totalCheckpoints,
      deltas: this.totalDeltas,
      levelChanges: this.totalLevelChanges,
      trades: this.trades.length,
      gaps: this.gaps.length + this.tradeGaps.length,
      start_us: tl?.start_us ?? null,
      end_us: tl?.end_us ?? null,
    };
  }

  /** Drops all recorded history to release memory immediately. */
  clear(): void {
    this.stretches = [];
    this.gaps = [];
    this.pendingGap = false;
    this.totalCheckpoints = 0;
    this.totalDeltas = 0;
    this.totalLevelChanges = 0;
    this.trades = [];
    this.tradeIds.clear();
    this.tradeGaps = [];
    this.pendingTradeGapFrom = null;
    this.timelineCache = null;
  }

  private foldOldestDelta(stretch: Stretch): void {
    const d0 = stretch.deltas[0]!;
    const cp0 = stretch.checkpoints[0]!;
    const nextCp = stretch.checkpoints[1];
    if (nextCp && nextCp.order <= d0.order) {
      // A real checkpoint already supersedes cp0: drop cp0 and any deltas covered by nextCp.
      stretch.checkpoints.shift();
      this.totalCheckpoints--;
      while (stretch.deltas.length > 0 && stretch.deltas[0]!.order <= nextCp.order) {
        const d = stretch.deltas.shift()!;
        this.totalDeltas--;
        this.totalLevelChanges -= d.changeCount;
      }
      stretch.start_us = nextCp.ts_us;
      return;
    }
    if (d0.order > cp0.order) {
      const bids = makeSide(true, cp0.bids);
      const asks = makeSide(false, cp0.asks);
      applyDeltaInto(bids, asks, d0);
      stretch.checkpoints[0] = {
        order: d0.order,
        ts_us: d0.ts_us,
        ts_precision: d0.ts_precision,
        seq: d0.seq,
        bids: bids.snapshot(this.maxLevels),
        asks: asks.snapshot(this.maxLevels),
      };
      stretch.start_us = d0.ts_us;
    }
    stretch.deltas.shift();
    this.totalDeltas--;
    this.totalLevelChanges -= d0.changeCount;
    // Drop a superseded leading checkpoint if the next one matches the folded order.
    if (stretch.checkpoints.length > 1 && stretch.checkpoints[1]!.order <= stretch.checkpoints[0]!.order) {
      stretch.checkpoints.shift();
      this.totalCheckpoints--;
      stretch.start_us = stretch.checkpoints[0]!.ts_us;
    }
  }

  private dropOldestStretch(): void {
    const removed = this.stretches.shift();
    if (!removed) return;
    this.totalCheckpoints -= removed.checkpoints.length;
    this.totalDeltas -= removed.deltas.length;
    for (const d of removed.deltas) this.totalLevelChanges -= d.changeCount;
    const next = this.stretches[0];
    this.gaps = next ? this.gaps.filter((g) => g.from_us >= next.start_us) : [];
  }

  private pruneBooks(newestTs: number): void {
    const cutoff = newestTs - this.windowUs;

    while (this.stretches.length > 0 && this.stretches[0]!.end_us < cutoff) {
      this.dropOldestStretch();
    }
    this.gaps = this.gaps.filter((g) => g.to_us >= cutoff);

    // Advance the oldest kept stretch to stay within the time window.
    const head = this.stretches[0];
    if (head) {
      while (head.checkpoints.length > 1 && head.checkpoints[1]!.ts_us <= cutoff) {
        const dropOrder = head.checkpoints[1]!.order;
        head.checkpoints.shift();
        this.totalCheckpoints--;
        while (head.deltas.length > 0 && head.deltas[0]!.order <= dropOrder) {
          const d = head.deltas.shift()!;
          this.totalDeltas--;
          this.totalLevelChanges -= d.changeCount;
        }
        head.start_us = head.checkpoints[0]!.ts_us;
      }
      while (head.deltas.length > 0 && head.start_us < cutoff) {
        this.foldOldestDelta(head);
      }
      // Trim trailing leading checkpoint if a single snapshot fell past cutoff.
      if (head.deltas.length === 0 && head.checkpoints.length > 0 && head.start_us < cutoff && head.end_us < cutoff) {
        this.dropOldestStretch();
      }
    }

    // Enforce delta and level-change caps, oldest first.
    while ((this.totalDeltas > this.maxDeltas || this.totalLevelChanges > this.maxLevelChanges) && this.stretches.length > 0) {
      const oldest = this.stretches[0]!;
      if (oldest.deltas.length === 0) {
        if (this.stretches.length > 1) this.dropOldestStretch();
        else break;
      } else {
        this.foldOldestDelta(oldest);
      }
    }

    // Enforce checkpoint cap: drop an intermediate checkpoint first so coverage stays intact.
    while (this.totalCheckpoints > this.maxCheckpoints && this.stretches.length > 0) {
      const withExtra = this.stretches.find((s) => s.checkpoints.length > 2);
      if (withExtra) {
        withExtra.checkpoints.splice(1, 1);
        this.totalCheckpoints--;
        continue;
      }
      const oldest = this.stretches[0]!;
      if (oldest.checkpoints.length > 1) {
        const nextOrder = oldest.checkpoints[1]!.order;
        oldest.checkpoints.shift();
        this.totalCheckpoints--;
        while (oldest.deltas.length > 0 && oldest.deltas[0]!.order <= nextOrder) {
          const d = oldest.deltas.shift()!;
          this.totalDeltas--;
          this.totalLevelChanges -= d.changeCount;
        }
        oldest.start_us = oldest.checkpoints[0]!.ts_us;
      } else if (this.stretches.length > 1) {
        this.dropOldestStretch();
      } else {
        break;
      }
    }
  }

  private pruneTrades(): void {
    const newest = this.trades.at(-1)?.ts_us;
    if (newest === undefined) return;
    const cutoff = newest - this.windowUs;
    let drop = 0;
    while (drop < this.trades.length && (this.trades[drop]!.ts_us < cutoff || this.trades.length - drop > this.maxTrades)) {
      this.tradeIds.delete(this.trades[drop]!.id);
      drop++;
    }
    if (drop > 0) this.trades.splice(0, drop);
    this.tradeGaps = this.tradeGaps.filter((g) => g.to_us >= cutoff);
  }
}
