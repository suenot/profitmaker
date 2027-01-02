import type { TradeGap } from '../../data/tape';
import { durationText } from '../../trading/steps';

const SECOND_US = 1_000_000;

export const isGap = <T extends object>(row: T | TradeGap): row is TradeGap => 'from_us' in row;

/**
 * Rows in time order, either way, with the gaps of the tape (oldest first)
 * where they belong. A gap older than every row is left out: the tape ends
 * there anyway.
 */
export function withGaps<T extends object>(rows: readonly T[], gaps: readonly TradeGap[], time: (row: T) => number, newestFirst: boolean): (T | TradeGap)[] {
  if (!gaps.length) return [...rows];
  const out: (T | TradeGap)[] = [];
  let next = gaps.length - 1;
  for (const row of newestFirst ? rows : [...rows].reverse()) {
    while (next >= 0 && gaps[next]!.from_us >= time(row)) out.push(gaps[next--]!);
    out.push(row);
  }
  return newestFirst ? out : out.reverse();
}

/** "12s without data": whole seconds, the times of the prints around it have the rest. */
export function gapText(gap: TradeGap): string {
  const us = gap.to_us - gap.from_us;
  return `${us < SECOND_US ? 'under 1s' : durationText(Math.round(us / SECOND_US) * SECOND_US)} without data`;
}
