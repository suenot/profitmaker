import { createMemo, onCleanup, type Accessor } from 'solid-js';
import type { FootprintTimeframe, Timeframe } from '@profitmaker/types/contract';
import type { DataClient, MarketHandle, MarketKind } from '../data/client';
import type { MarketInstrument } from './env';

/**
 * A DataClient handle for the instrument, released when the instrument
 * changes or the widget unmounts. Widgets on the same key share one
 * subscription (the DataClient counts references).
 */
export function useMarketHandle(
  data: DataClient,
  instrument: () => MarketInstrument | null,
  type: MarketKind,
  timeframe?: () => Timeframe | FootprintTimeframe,
): Accessor<MarketHandle | null> {
  return createMemo(() => {
    const i = instrument();
    if (!i) return null;
    const tf = type === 'candles' || type === 'footprint' ? timeframe?.() : undefined;
    const handle = data.market({ exchange: i.exchange, market: i.market, symbol: i.symbol, type, ...(tf ? { timeframe: tf } : {}) });
    onCleanup(() => handle.release());
    return handle;
  });
}

/** A short line on how the data arrives, for the settings drawer. */
export function transportLabel(h: Pick<MarketHandle, 'status' | 'transport' | 'isFallback'>): string {
  const status = h.status();
  if (status === 'error') return 'Error';
  if (status === 'connecting') return 'Connecting';
  if (status === 'retrying') return 'Reconnecting';
  if (h.isFallback()) return 'REST polling (stream unavailable)';
  const t = h.transport();
  if (t === 'push') return 'Stream, pushed by the exchange';
  if (t === 'pull') return 'Stream, polled by the server';
  if (t === 'rest') return 'REST polling';
  return 'Live';
}
