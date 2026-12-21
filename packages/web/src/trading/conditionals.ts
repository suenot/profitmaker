import type { ConditionalOrder } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import type { TradeTarget } from './orders';

/**
 * Conditional orders the server keeps and fires (contract 1.8.0) as the
 * widgets show them: a label, a short tag for a ladder row, the price they
 * fire at and a cancel. Place Order, User Trading Data, the DOM Ladder and
 * the Scalper share these, so they agree on where an order sits.
 */

export const KIND_LABEL: Record<ConditionalOrder['kind'], string> = {
  take_profit: 'Take profit',
  stop_loss: 'Stop loss',
  trailing_stop: 'Trailing stop',
  trigger: 'Stop',
};

/** The tag on a ladder row. */
export const KIND_TAG: Record<ConditionalOrder['kind'], string> = {
  take_profit: 'TP',
  stop_loss: 'SL',
  trailing_stop: 'TS',
  trigger: 'STP',
};

/** The level of a trailing stop, as the server computes it: a sell trails below the best price, a buy above it. */
export function trailingLevel(o: Pick<ConditionalOrder, 'side' | 'trail_percent' | 'trail_amount'>, peak: number): number {
  const down = o.side === 'sell';
  if (o.trail_percent) return down ? peak * (1 - o.trail_percent / 100) : peak * (1 + o.trail_percent / 100);
  return down ? peak - (o.trail_amount ?? 0) : peak + (o.trail_amount ?? 0);
}

/**
 * The price an order fires at: its trigger price, or a trailing stop's level
 * behind the best price. The page hears of a new best price only when the
 * order changes, so `last` moves it on the way the server does. Null for a
 * trailing stop before any price is known.
 */
export function conditionalLevel(o: ConditionalOrder, last: number | null = null): number | null {
  if (o.kind !== 'trailing_stop') return o.trigger_price;
  const seen = last !== null && last > 0 ? last : null;
  const best = o.peak_price;
  const peak = best === null ? seen : seen === null ? best : o.side === 'sell' ? Math.max(best, seen) : Math.min(best, seen);
  return peak === null ? null : trailingLevel(o, peak);
}

/** "Stop loss: sell 0.5 at ≤ 97.0", "Trailing stop: sell 0.5, 2% behind 104.0". */
export function conditionalLabel(o: ConditionalOrder, price: (p: number) => string, amount: (a: number) => string): string {
  const head = `${KIND_LABEL[o.kind]}: ${o.side} ${amount(o.amount)}`;
  if (o.kind !== 'trailing_stop') return `${head} at ${o.when === 'above' ? '≥' : '≤'} ${o.trigger_price !== null ? price(o.trigger_price) : '—'}`;
  const trail = o.trail_percent !== null ? `${o.trail_percent}%` : price(o.trail_amount ?? 0);
  return `${head}, ${trail} behind ${o.peak_price !== null ? price(o.peak_price) : 'the best price'}`;
}

/**
 * The best price each trailing stop has seen, as a widget observes it. The
 * server keeps its own and tells the page only when an order changes, so a
 * widget remembers the best last price it saw: a retracement does not pull
 * the level back. Call it with the active orders and the last price; it
 * returns the orders with that best price and forgets orders that are gone.
 */
export function createTrailingPeaks() {
  const seen = new Map<string, number>();
  return (list: readonly ConditionalOrder[], last: number | null): ConditionalOrder[] => {
    const live = new Set<string>();
    const out = list.map((o) => {
      if (o.kind !== 'trailing_stop') return o;
      live.add(o.id);
      const known = [seen.get(o.id), o.peak_price ?? undefined, last !== null && last > 0 ? last : undefined].filter((v): v is number => v !== undefined);
      if (!known.length) return o;
      const peak = o.side === 'sell' ? Math.max(...known) : Math.min(...known);
      seen.set(o.id, peak);
      return peak === o.peak_price ? o : { ...o, peak_price: peak };
    });
    for (const id of seen.keys()) if (!live.has(id)) seen.delete(id);
    return out;
  };
}

/** The active orders of one account and instrument. */
export function conditionalsOf(list: readonly ConditionalOrder[], t: TradeTarget | null): ConditionalOrder[] {
  if (!t) return [];
  return list.filter((o) => o.status === 'active' && o.account_id === t.account_id && o.exchange === t.exchange && o.market === t.market && o.symbol === t.symbol);
}

/**
 * Stops watching each order; nothing is sent to the exchange. The canceled
 * order the server answers goes into the bus list at once: over HTTP (the
 * stream not ready) no change event reaches this page.
 */
export async function cancelConditionals(bus: Pick<Bus, 'query'> & Partial<Pick<Bus, 'applyConditional'>>, ids: readonly string[]): Promise<{ canceled: number; failed: string[] }> {
  const failed: string[] = [];
  let canceled = 0;
  for (const id of ids) {
    try {
      const value = await bus.query('conditional.cancel', { id });
      bus.applyConditional?.(value);
      canceled++;
    } catch (err) {
      failed.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { canceled, failed };
}
