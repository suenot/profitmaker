import type { BookLevel } from '@profitmaker/types/contract';
import type { WireMessage } from './wire';

/** Deltas kept while a snapshot is on its way; more than this means the feed is stuck. */
const MAX_PENDING = 5_000;

type BookMessage = WireMessage<'book'>;

/**
 * One order book rebuilt from numbered deltas. It needs a snapshot first (the
 * answer to a request, or one published on the channel); deltas that come
 * before it wait and are applied on top in order.
 */
export class BookAssembler {
  private readonly bids = new Map<number, number>();
  private readonly asks = new Map<number, number>();
  private at: { epoch: string; seq: number } | null = null;
  private pending: BookMessage[] = [];

  get ready(): boolean {
    return this.at !== null;
  }

  /** A message of the channel: the book changed, nothing new, or a snapshot is needed. */
  apply(m: BookMessage): 'changed' | 'same' | 'gap' {
    const at = this.at;
    if (m.data.update === 'snapshot') {
      // An answer that was overtaken by deltas already applied.
      return at !== null && m.epoch === at.epoch && m.seq <= at.seq ? 'same' : this.reset(m);
    }
    if (at === null) {
      if (this.pending.length >= MAX_PENDING) this.pending = [];
      this.pending.push(m);
      return 'same';
    }
    if (m.epoch === at.epoch && m.seq <= at.seq) return 'same';
    if (m.epoch !== at.epoch || m.seq !== at.seq + 1) {
      this.at = null;
      this.pending = [m];
      return 'gap';
    }
    this.change(m);
    return 'changed';
  }

  /** The whole book as of the message's sequence number, then the deltas that waited for it. */
  private reset(m: BookMessage): 'changed' | 'gap' {
    const waiting = this.pending;
    this.pending = [];
    this.bids.clear();
    this.asks.clear();
    this.change(m);
    // Deltas of an earlier edge run are older than the snapshot.
    const from = waiting.findIndex((d) => d.epoch === m.epoch);
    if (from < 0) return 'changed';
    const rest = waiting.slice(from);
    for (const [i, delta] of rest.entries()) {
      if (this.apply(delta) !== 'gap') continue;
      this.pending = rest.slice(i);
      return 'gap';
    }
    return 'changed';
  }

  levels(): { bids: BookLevel[]; asks: BookLevel[] } {
    return {
      bids: [...this.bids].sort((a, b) => b[0] - a[0]),
      asks: [...this.asks].sort((a, b) => a[0] - b[0]),
    };
  }

  private change(m: BookMessage): void {
    for (const [side, changes] of [
      [this.bids, m.data.bids],
      [this.asks, m.data.asks],
    ] as const) {
      for (const [price, amount] of changes) {
        if (amount === 0) side.delete(price);
        else side.set(price, amount);
      }
    }
    this.at = { epoch: m.epoch, seq: m.seq };
  }
}
