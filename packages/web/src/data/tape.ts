import type { Trade } from '@profitmaker/types/contract';
import { TradeRing } from './structures';

/**
 * The tape of one market, put together from two sources: the stream, which
 * sends each trade once and nothing of what it missed, and REST answers, which
 * hold the last trades up to some moment. The tape knows between which trades
 * the stream was away, takes from an answer only what belongs there, and says
 * where trades may still be missing.
 */

/** Trades may be missing between these two moments; both are times of trades on the tape. */
export interface TradeGap {
  from_us: number;
  to_us: number;
}

/** A stretch of time the stream did not cover. */
interface Hole {
  /** The last trade before it; null: the tape begins here. */
  from: number | null;
  /** The first trade the stream sent after it; null: none yet. */
  to: number | null;
  /** `from` is a trade of an answer, not of the stream. */
  answered: boolean;
  /** No answer is expected to fill it any more. */
  lost: boolean;
}

export class TradeTape {
  private readonly ring: TradeRing;
  /** In time order; only the last one can be open (`to` is null). */
  private holes: Hole[] = [{ from: null, to: null, answered: false, lost: false }];
  /** Trades of the ring that came with an answer first. */
  private answered = new Set<string>();
  /** Whether the answers name a trade as the stream does; found out again after every pause, the source can be another one then. */
  private names: 'same' | 'other' | 'unknown' = 'unknown';
  /** Up to here the tape has what there is: an unknown trade from before is one it has under another name. */
  private floor = -Infinity;

  constructor(readonly capacity: number) {
    this.ring = new TradeRing(capacity);
  }

  /** Oldest first. */
  toArray(): Trade[] {
    return this.ring.toArray();
  }

  /** The stream sends again after a pause, and no answer has reached that moment yet. */
  get waiting(): boolean {
    return this.holes.some((h) => h.from !== null && h.to !== null && !h.lost);
  }

  gaps(): TradeGap[] {
    return this.holes.flatMap((h) => (h.lost && h.from !== null && h.to !== null ? [{ from_us: h.from, to_us: h.to }] : []));
  }

  /** The stream stopped or starts anew: what it sends next does not follow on the last trade. */
  interrupt(): void {
    this.names = 'unknown';
    if (this.holes.at(-1)?.to === null) return;
    const from = this.ring.last()?.ts_us ?? null;
    this.holes.push({ from, to: null, answered: false, lost: false });
    this.floor = from ?? -Infinity;
  }

  /** Trades of the stream; returns how many new ones the tape kept. */
  live(trades: readonly Trade[]): number {
    const hole = this.holes.at(-1);
    const open = hole?.to === null ? hole : null;
    if (open && trades.some((t) => this.answered.has(t.id) && t.ts_us >= (open.from ?? -Infinity))) this.names = 'same';
    const fresh = trades.filter((t) => !this.ring.has(t.id) && !this.known(t));
    if (open) {
      // A stream that begins with trades the tape has left nothing out.
      if (fresh.length < trades.length) this.holes.pop();
      else if (fresh.length) open.to = fresh.reduce((min, t) => Math.min(min, t.ts_us), Infinity);
    }
    const added = this.ring.push(fresh);
    this.prune();
    return added;
  }

  /** A REST answer: the last trades of the market; returns how many new ones the tape kept. */
  read(trades: readonly Trade[]): number {
    if (!trades.length) return 0;
    const page = [...trades].sort((a, b) => a.ts_us - b.ts_us);
    const oldest = page[0]!.ts_us;
    const newest = page.at(-1)!.ts_us;
    this.compareNames(page, oldest, newest);

    const taken: Trade[] = [];
    this.holes = this.holes.flatMap((h) => {
      for (const t of page) if (this.inside(t, h)) taken.push(t);
      const left: Hole[] = [];
      if (h.from !== null && oldest > h.from) left.push({ ...h, to: Math.min(oldest, h.to ?? Infinity), lost: true });
      if (h.to !== null && newest >= h.to) return left;
      left.push(newest > (h.from ?? -Infinity) ? { from: newest, to: h.to, answered: true, lost: false } : h);
      return left;
    });
    for (const t of taken) {
      this.floor = Math.max(this.floor, t.ts_us);
      if (!this.ring.has(t.id)) this.answered.add(t.id);
    }
    const added = this.ring.push(taken);
    this.answered = new Set([...this.answered].filter((id) => this.ring.has(id)));
    this.prune();
    return added;
  }

  /** No more answers are asked for: what they did not fill stays a gap. */
  giveUp(): void {
    for (const h of this.holes) if (h.to !== null) h.lost = true;
  }

  /** An unknown trade from before the floor, where names say nothing: the tape has it already. */
  private known(t: Trade): boolean {
    if (this.names === 'same') return false;
    return t.ts_us < this.floor || (this.names === 'other' && t.ts_us === this.floor);
  }

  /** Trades of one moment can lie on both sides of an edge: only their names tell which ones the tape has. */
  private inside(t: Trade, h: Hole): boolean {
    const after = h.from === null || t.ts_us > h.from || (t.ts_us === h.from && (h.answered || this.names === 'same'));
    const before = h.to === null || t.ts_us < h.to || (t.ts_us === h.to && this.names === 'same');
    return after && before;
  }

  private compareNames(page: readonly Trade[], oldest: number, newest: number): void {
    const names = new Set(page.map((t) => t.id));
    const streamed = this.ring.toArray().filter((t) => t.ts_us >= oldest && t.ts_us <= newest && !this.answered.has(t.id));
    if (streamed.length) this.names = streamed.some((t) => names.has(t.id)) ? 'same' : 'other';
  }

  /** Holes older than everything a full tape keeps are of no use to anybody. */
  private prune(): void {
    if (this.ring.length < this.capacity) return;
    const first = this.ring.first()!.ts_us;
    this.holes = this.holes.filter((h) => h.to === null || h.to > first);
  }
}
