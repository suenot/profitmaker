import type { Candle } from '@profitmaker/types';

export type CandleUpdateType = 'initial_load' | 'new_candles' | 'update_last_candle';

export interface CandleMerge {
  /** The series to store; the `existing` array itself when nothing changed. */
  candles: readonly Candle[];
  /** Chart event to emit, or null when the update carried nothing. */
  eventType: CandleUpdateType | null;
  eventData: {
    totalCandles?: number;
    newCandles?: Candle[];
    newCandlesCount?: number;
    lastCandle?: Candle;
  };
}

/** True when `incoming` is strictly ascending and starts at or after `from`. */
function isAscendingFrom(incoming: readonly Candle[], from: number): boolean {
  let previous = from - 1;
  for (const candle of incoming) {
    if (candle.timestamp <= previous) return false;
    previous = candle.timestamp;
  }
  return incoming.length > 0 && incoming[0].timestamp >= from;
}

/**
 * Merges a candle update into a stored series (#86). Streams almost always
 * re-send the open candle and/or append after it: that case is a copy of the
 * series with its tail replaced, with no map and no sort. Anything else
 * (backfill, overlap, unordered or duplicate timestamps) takes the full
 * merge: last write per timestamp wins, sorted by time. Inputs are never
 * mutated, so frozen store arrays are fine.
 */
export function mergeCandleUpdate(existing: readonly Candle[], incoming: readonly Candle[]): CandleMerge {
  if (existing.length === 0) {
    return {
      candles: incoming,
      eventType: 'initial_load',
      eventData: { totalCandles: incoming.length, newCandles: [...incoming] },
    };
  }
  if (incoming.length === 0) return { candles: existing, eventType: null, eventData: {} };

  const lastTime = existing[existing.length - 1].timestamp;
  let candles: Candle[];
  if (isAscendingFrom(incoming, lastTime)) {
    const keep = incoming[0].timestamp === lastTime ? existing.length - 1 : existing.length;
    candles = existing.slice(0, keep).concat(incoming);
  } else {
    const byTime = new Map<number, Candle>();
    for (const candle of existing) byTime.set(candle.timestamp, candle);
    for (const candle of incoming) byTime.set(candle.timestamp, candle);
    candles = Array.from(byTime.values()).sort((a, b) => a.timestamp - b.timestamp);
  }

  const newCandles: Candle[] = [];
  let lastCandle: Candle | undefined;
  for (const candle of incoming) {
    if (candle.timestamp > lastTime) newCandles.push(candle);
    else if (candle.timestamp === lastTime) lastCandle = candle;
  }

  if (newCandles.length > 0) {
    return {
      candles,
      eventType: 'new_candles',
      eventData: {
        newCandlesCount: newCandles.length,
        newCandles,
        totalCandles: candles.length,
        ...(lastCandle ? { lastCandle } : {}),
      },
    };
  }
  if (lastCandle) {
    return { candles, eventType: 'update_last_candle', eventData: { lastCandle, totalCandles: candles.length } };
  }
  // Only history before the open candle changed: stored, no live event.
  return { candles, eventType: null, eventData: {} };
}
