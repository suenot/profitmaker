import type { Trade } from '@profitmaker/types/contract';
import type { TradeGap } from '../../data/tape';
import { isGap } from './gaps';

export type Edge = 'top' | 'bottom';

/** The lines of a tape and the height of each, as they are or were drawn. */
export interface DrawnLines {
  lines: readonly (Trade | TradeGap)[];
  rowH: number;
}

/** A browser rounds scroll positions: this close to the edge counts as there. */
const EDGE_PX = 2;

export function standsAtEdge(edge: Edge, s: { scrollTop: number; scrollHeight: number; clientHeight: number }): boolean {
  return edge === 'top' ? s.scrollTop <= EDGE_PX : s.scrollHeight - s.clientHeight - s.scrollTop <= EDGE_PX;
}

/** A line keeps its name while prints come and go; a merged row grows, but keeps the id of its first print. */
const nameOf = (line: Trade | TradeGap): string => (isGap(line) ? `gap ${line.from_us}` : `print ${line.id}`);

/**
 * The scroll position that keeps the lines in view where they are while the
 * tape changes around them: the first of them that is still there stays at its
 * height. When the tape dropped them all, the nearest line above counts. Null
 * when it kept no line that was drawn there before.
 */
export function keptScrollTop(before: DrawnLines, after: DrawnLines, scrollTop: number): number | null {
  const now = new Map(after.lines.map((line, i) => [nameOf(line), i]));
  const position = scrollTop / before.rowH;
  const first = Math.min(Math.max(0, Math.floor(position)), before.lines.length);
  const at = (i: number): number | null => {
    const line = now.get(nameOf(before.lines[i]!));
    return line === undefined ? null : Math.max(0, (line - i + position) * after.rowH);
  };
  for (let i = first; i < before.lines.length; i++) {
    const top = at(i);
    if (top !== null) return top;
  }
  for (let i = first - 1; i >= 0; i--) {
    const top = at(i);
    if (top !== null) return top;
  }
  return null;
}
