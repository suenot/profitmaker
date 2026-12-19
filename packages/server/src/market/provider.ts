import type { ProviderRequestConfig } from '@profitmaker/types';
import type {
  Balances,
  Candles,
  FuturesStats,
  Market,
  MarketInfo,
  MyTrades,
  OrderBook,
  Orders,
  Positions,
  ProviderCapabilities,
  ProviderKind,
  StreamType,
  Ticker,
  Timeframe,
  Trades,
  TsUs,
} from '@profitmaker/types/contract';

/**
 * A market data provider as the v2 routes and the stream hub see it: answers
 * in contract v1, whatever the source speaks. Built-in and module providers
 * get here through the ccxt-shape adapter (./adapter), remote services
 * through ./remote.
 */

export interface InstrumentRequest {
  exchange: string;
  market: Market;
  symbol: string;
}

export interface OrderBookRequest extends InstrumentRequest {
  limit?: number;
}

export interface TradesRequest extends InstrumentRequest {
  since_us?: TsUs;
  limit?: number;
}

export interface CandlesRequest extends InstrumentRequest {
  timeframe: Timeframe;
  since_us?: TsUs;
  limit?: number;
}

export interface StreamRequest extends InstrumentRequest {
  type: StreamType;
  timeframe?: Timeframe;
}

export type StreamUpdate =
  | { type: 'ticker'; data: Ticker }
  | { type: 'orderbook'; data: OrderBook }
  | { type: 'trades'; data: Trades }
  | { type: 'candles'; data: Candles };

/** An account call: the routing plus the keys the server resolved for it. */
export interface AccountRequest {
  exchange: string;
  market?: Market;
  accountId: string;
  config: ProviderRequestConfig;
}

export interface AccountApi {
  balances(req: AccountRequest & { wallet?: string }): Promise<Balances>;
  orders(req: AccountRequest & { symbol?: string; status: 'open' | 'all'; since_us?: TsUs; limit?: number }): Promise<Orders>;
  positions(req: AccountRequest & { symbols?: string[] }): Promise<Positions>;
  myTrades(req: AccountRequest & { symbol?: string; since_us?: TsUs; limit?: number }): Promise<MyTrades>;
}

export interface MarketProvider {
  readonly id: string;
  readonly displayName: string;
  readonly kind: ProviderKind;
  /** Lower wins when several providers serve a request. */
  readonly priority: number;
  readonly moduleId?: string;

  capabilities(): ProviderCapabilities;
  /** Exchange ids this provider serves, sorted. */
  exchanges(): Promise<string[]>;
  symbols(exchange: string, market: Market): Promise<string[]>;
  marketInfo(req: InstrumentRequest): Promise<MarketInfo | null>;

  ticker(req: InstrumentRequest): Promise<Ticker>;
  orderBook(req: OrderBookRequest): Promise<OrderBook>;
  trades(req: TradesRequest): Promise<Trades>;
  candles(req: CandlesRequest): Promise<Candles>;
  futuresStats?(req: InstrumentRequest): Promise<FuturesStats | null>;

  /**
   * Push stream of one channel, until `signal` aborts. Absent, or throwing
   * NOT_SUPPORTED before its first update: the hub polls the fetch methods.
   */
  stream?(req: StreamRequest, signal: AbortSignal): AsyncIterable<StreamUpdate>;

  /** Private account reads; absent for providers without accounts. */
  account?: AccountApi;
}
