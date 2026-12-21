/**
 * A price picked in one widget for the others of its group: a click on a level
 * of the Order Book fills the price of the group's Place Order. Events, not
 * state: a pick acts once, on the widgets open at that moment, and is not kept.
 */
export interface PricePick {
  price: number;
  /** The instrument the price belongs to: [exchange, market, symbol] as JSON. A widget on another instrument ignores it. */
  instrument: string;
  /** The side of the book the price was picked on. */
  side: 'bid' | 'ask';
}

export type Picks = ReturnType<typeof createPicks>;

export function createPicks() {
  const listeners = new Map<string, Set<(p: PricePick) => void>>();
  return {
    /** Sends a price to the widgets of the group. */
    pick(groupId: string, p: PricePick): void {
      // A copy: a listener may unsubscribe while the pick goes round.
      for (const fn of Array.from(listeners.get(groupId) ?? [])) fn(p);
    },
    /** Listens to the group's picks; returns the unsubscribe. */
    on(groupId: string, fn: (p: PricePick) => void): () => void {
      let set = listeners.get(groupId);
      if (!set) listeners.set(groupId, (set = new Set()));
      set.add(fn);
      return () => {
        set!.delete(fn);
        if (set!.size === 0) listeners.delete(groupId);
      };
    },
  };
}
