import type { Candle } from '@profitmaker/types/contract';

/** Pure parts of the marks laid over the chart: which candle, and which marks share one spot. */

/** Something that happened at a moment: a headline, a signal. */
export interface ChartMark {
  id: string;
  ts_us: number;
}

/** Marks drawn as one: those of neighbouring candles that would overlap. */
export interface Cluster<M extends ChartMark> {
  /** Stays the same while the chart moves. */
  key: string;
  /** Indexes of its oldest and newest candle. */
  from: number;
  to: number;
  /** Newest first. */
  marks: M[];
}

/**
 * The index of the candle a moment falls in, -1 when it is before the first
 * or after the last. The length of the last candle is taken from the one
 * before it. A moment in a gap belongs to the candle before the gap.
 */
export function candleAt(candles: readonly Candle[], tsUs: number): number {
  const n = candles.length;
  if (n < 2 || tsUs < candles[0]!.ts_us) return -1;
  const last = candles[n - 1]!.ts_us;
  if (tsUs >= last) return tsUs < last + (last - candles[n - 2]!.ts_us) ? n - 1 : -1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (candles[mid]!.ts_us <= tsUs) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Joins marks (newest first) whose candles are closer than `minGap` candles
 * to the newest candle of a cluster. Counting from the newest mark in candles
 * and not in pixels keeps clusters whole while the chart is dragged and when
 * older candles load; only a zoom changes them.
 */
export function clusterMarks<M extends ChartMark>(candles: readonly Candle[], marks: readonly M[], minGap: number): Cluster<M>[] {
  const out: Cluster<M>[] = [];
  let open: Cluster<M> | undefined;
  for (const m of marks) {
    const i = candleAt(candles, m.ts_us);
    if (i < 0) continue;
    if (open && open.to - i < minGap) {
      open.from = i;
      open.marks.push(m);
    } else {
      open = { key: String(candles[i]!.ts_us), from: i, to: i, marks: [m] };
      out.push(open);
    }
  }
  return out;
}
