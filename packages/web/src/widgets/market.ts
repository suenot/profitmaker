import { createMemo, onCleanup, type Accessor } from 'solid-js';
import type { FootprintTimeframe, Timeframe } from '@profitmaker/types/contract';
import type { DataClient, MarketHandle, MarketKind } from '../data/client';
import type { MarketInstrument, WidgetEnv } from './env';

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

/** The data was refused because nobody is signed in: signing in is the way to it. */
export function signInNeeded(env: Pick<WidgetEnv, 'portfolio'>, error: { code: string } | null | undefined): boolean {
  return error?.code === 'UNAUTHORIZED' && !env.portfolio.signedIn();
}

/** The instrument a market widget draws; null without one, and while its data waits for a sign-in. */
export function shownMarket(env: Pick<WidgetEnv, 'portfolio' | 'instrument'>, error: { code: string } | null | undefined): MarketInstrument | null {
  return signInNeeded(env, error) ? null : env.instrument();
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
