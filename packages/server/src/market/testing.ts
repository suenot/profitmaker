import {
  asTsUs,
  type Candles,
  type OrderBook,
  type ProviderCapabilities,
  type Ticker,
  type Trades,
} from '@profitmaker/types/contract';
import type { InstrumentRequest, MarketProvider, StreamRequest, StreamUpdate } from './provider';

/** Test doubles for the market layer. Not imported by production code. */

export const T = asTsUs(1_766_145_600_000_000);

export const ticker = (req: InstrumentRequest, last = 1): Ticker => ({
  exchange: req.exchange,
  market: req.market,
  symbol: req.symbol,
  ts_us: T,
  ts_precision: 'ms',
  bid: last - 0.5,
  ask: last + 0.5,
  last,
});

export const book = (req: InstrumentRequest, bids: Array<[number, number]>, asks: Array<[number, number]> = []): OrderBook => ({
  exchange: req.exchange,
  market: req.market,
  symbol: req.symbol,
  ts_us: T,
  ts_precision: 'ms',
  bids,
  asks,
});

export const trades = (req: InstrumentRequest, ids: string[]): Trades => ({
  exchange: req.exchange,
  market: req.market,
  symbol: req.symbol,
  ts_precision: 'ms',
  trades: ids.map((id, i) => ({ id, ts_us: asTsUs(T + i), price: 1, amount: 1, side: 'buy' as const })),
});

export const candles = (req: InstrumentRequest, closes: number[]): Candles => ({
  exchange: req.exchange,
  market: req.market,
  symbol: req.symbol,
  timeframe: '1m',
  ts_precision: 'ms',
  candles: closes.map((close, i) => ({ ts_us: asTsUs(T + i * 60_000_000), open: 1, high: 2, low: 0.5, close, volume: 1 })),
});

export const caps = (over: Partial<ProviderCapabilities> = {}): ProviderCapabilities => ({
  exchanges: '*',
  markets: ['spot', 'futures'],
  data: {
    ticker: { fetch: true, stream: 'push' },
    orderbook: { fetch: true, stream: 'push' },
    trades: { fetch: true, stream: 'push' },
    candles: { fetch: true, stream: 'push' },
  },
  trading: false,
  ...over,
});

export interface FakeOptions {
  id: string;
  priority?: number;
  removed?: AbortSignal;
  capabilities?: ProviderCapabilities;
  /** Called by every fetch method; throw to fail. */
  onFetch?: (method: string, req: InstrumentRequest) => void;
  /** Push stream; omit for a pull-only provider. */
  stream?: (req: StreamRequest, signal: AbortSignal) => AsyncIterable<StreamUpdate>;
  fetchTicker?: (req: InstrumentRequest) => Ticker;
  fetchBook?: (req: InstrumentRequest) => OrderBook;
  fetchTrades?: (req: InstrumentRequest) => Trades;
}

export function fakeProvider(o: FakeOptions): MarketProvider & { calls: string[] } {
  const calls: string[] = [];
  const hit = (method: string, req: InstrumentRequest) => {
    calls.push(method);
    o.onFetch?.(method, req);
  };
  return {
    id: o.id,
    displayName: o.id,
    kind: 'builtin',
    priority: o.priority ?? 100,
    ...(o.removed ? { removed: o.removed } : {}),
    calls,
    capabilities: () => o.capabilities ?? caps(),
    exchanges: async () => ['binance'],
    symbols: async () => ['BTC/USDT'],
    marketInfo: async () => null,
    ticker: async (req) => {
      hit('ticker', req);
      return o.fetchTicker ? o.fetchTicker(req) : ticker(req);
    },
    orderBook: async (req) => {
      hit('orderBook', req);
      return o.fetchBook ? o.fetchBook(req) : book(req, [[1, 1]]);
    },
    trades: async (req) => {
      hit('trades', req);
      return o.fetchTrades ? o.fetchTrades(req) : trades(req, ['a']);
    },
    candles: async (req) => {
      hit('candles', req);
      return candles(req, [1]);
    },
    ...(o.stream ? { stream: o.stream } : {}),
  };
}

/** A push source the test feeds by hand. */
export function manualStream() {
  const queue: Array<StreamUpdate | Error> = [];
  let wake: (() => void) | null = null;
  let opened = 0;
  let closed = 0;
  return {
    push(item: StreamUpdate | Error) {
      queue.push(item);
      wake?.();
    },
    get opened() {
      return opened;
    },
    get closed() {
      return closed;
    },
    stream: async function* (_req: StreamRequest, signal: AbortSignal): AsyncGenerator<StreamUpdate> {
      opened += 1;
      const onAbort = () => wake?.();
      signal.addEventListener('abort', onAbort);
      try {
        while (!signal.aborted) {
          if (queue.length === 0) {
            await new Promise<void>((r) => (wake = r));
            wake = null;
          }
          while (queue.length > 0 && !signal.aborted) {
            const item = queue.shift()!;
            if (item instanceof Error) throw item;
            yield item;
          }
        }
      } finally {
        closed += 1;
        signal.removeEventListener('abort', onAbort);
      }
    },
  };
}

/** Let pending promise callbacks run. */
export const tick = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
