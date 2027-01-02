import { createSignal, type Accessor, type Setter } from 'solid-js';

/**
 * Shared history time cursor for widgets of the same group showing the same
 * market (Order Book and Trades move together). null means live; a number is
 * an integer microsecond timestamp (ts_us). Ephemeral, never persisted.
 */
export interface HistoryCursor {
  get(key: string): number | null;
  set(key: string, ts_us: number | null): void;
}

export function historyCursorKey(groupId: string, instrument: { exchange: string; market: string; symbol: string }): string {
  return [groupId, instrument.exchange, instrument.market, instrument.symbol].join('\0');
}

export function createHistoryCursor(): HistoryCursor {
  const slots = new Map<string, [Accessor<number | null>, Setter<number | null>]>();
  const slotOf = (key: string) => {
    let slot = slots.get(key);
    if (!slot) {
      slot = createSignal<number | null>(null);
      slots.set(key, slot);
    }
    return slot;
  };
  return {
    get: (key) => slotOf(key)[0](),
    set: (key, ts_us) => {
      slotOf(key)[1](ts_us === null ? null : Math.trunc(ts_us));
    },
  };
}
