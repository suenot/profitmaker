import type { ProviderRequestConfig } from '@profitmaker/types';
import type {
  Balances,
  Candles,
  FuturesStats,
  Market,
  MarketInfo,
  Ledger,
  MyTrades,
  Order,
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

/** An order to place, as the orders.place command takes it. */
export interface OrderRequest {
  symbol: string;
  side: 'buy' | 'sell';
  type: 'limit' | 'market';
  amount: number;
  price?: number;
  reduce_only?: boolean;
  post_only?: boolean;
  time_in_force?: 'GTC' | 'IOC' | 'FOK';
  client_order_id?: string;
}

export interface AccountApi {
  balances(req: AccountRequest & { wallet?: string }): Promise<Balances>;
  orders(req: AccountRequest & { symbol?: string; status: 'open' | 'all'; since_us?: TsUs; limit?: number }): Promise<Orders>;
  positions(req: AccountRequest & { symbols?: string[] }): Promise<Positions>;
  myTrades(req: AccountRequest & { symbol?: string; since_us?: TsUs; limit?: number }): Promise<MyTrades>;
  /** Balance movements; absent for providers that do not read a ledger. */
  ledger?(req: AccountRequest & { wallet?: string; currency?: string; since_us?: TsUs; limit?: number }): Promise<Ledger>;
  /** Places an order; absent for providers that only read accounts. */
  placeOrder?(req: AccountRequest & { order: OrderRequest }): Promise<Order>;
  /** Cancels an order; the order as the exchange reports it after, or null when it did not say. */
  cancelOrder?(req: AccountRequest & { symbol: string; order_id: string }): Promise<Order | null>;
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
