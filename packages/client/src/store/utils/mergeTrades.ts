import type { Trade } from '../../types/dataProviders';

/** Trades kept per symbol in the store. */
export const MAX_STORED_TRADES = 1000;

/**
 * Identity of a print. Exchanges give trade ids; a trade without one is keyed
 * by its fields so the same print from two feeders still collapses.
 */
export function tradeKey(trade: Trade): string {
  if (trade.id !== undefined && trade.id !== null && String(trade.id) !== '') return `id:${trade.id}`;
  return `t:${trade.timestamp}|${trade.price}|${trade.amount}|${trade.side}`;
}

/**
 * Adds incoming trades to the stored tape without duplicates.
 *
 * Every feeder delivers overlapping windows: a REST poll re-fetches the latest
 * N trades, a watch call returns the exchange cache, a snapshot can land on top
 * of streamed data. Appending them blindly repeats prints on the tape and
 * double-counts volume in the footprint and heatmap.
 *
 * Returns `existing` itself when nothing new arrived, so callers can skip a
 * store write. The result is ordered by time and holds at most `limit` trades.
 */
export function mergeTrades(existing: Trade[], incoming: Trade[], limit: number = MAX_STORED_TRADES): Trade[] {
  if (!incoming.length) return existing;

  const seen = new Set<string>();
  for (const trade of existing) seen.add(tradeKey(trade));

  const fresh: Trade[] = [];
  for (const trade of incoming) {
    const key = tradeKey(trade);
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(trade);
  }
  if (!fresh.length) return existing;

  const combined = existing.concat(fresh);
  // An older window can arrive after a newer one (snapshot after stream).
  let ordered = true;
  for (let i = Math.max(existing.length, 1); i < combined.length; i += 1) {
    if (combined[i].timestamp < combined[i - 1].timestamp) {
      ordered = false;
      break;
    }
  }
  if (!ordered) combined.sort((a, b) => a.timestamp - b.timestamp);

  return combined.length > limit ? combined.slice(-limit) : combined;
}
