import type { ProviderRequestConfig } from '@profitmaker/types';
import type {
  Balances,
  Candles,
  FuturesStats,
  Market,
  MarketInfo,
  Ledger,
  LeverageMarkets,
  LeverageResults,
  Leverages,
  MarginLoan,
  MarginMode,
  MyTrades,
  TransferBalances,
  TransferResult,
  TransferWallets,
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
  /** Kept on the exchange as a trigger order (contract 1.9.0). */
  trigger_price?: number;
  trigger_when?: 'above' | 'below';
  /** Attached by the exchange to the entry (contract 1.9.0). */
  take_profit?: { trigger_price: number };
  stop_loss?: { trigger_price: number };
  /** Carried by the order itself, on the exchanges whose orders do (contract 1.29.0). */
  leverage?: number;
  /** Margin mode, required with market: 'margin' (contract 1.34.0). */
  margin_mode?: MarginMode;
  /** Automatic borrowing or repayment on margin orders; defaults to 'none' (contract 1.34.0). */
  loan?: MarginLoan;
}

export interface AccountApi {
  balances(req: AccountRequest & { wallet?: string; symbol?: string }): Promise<Balances>;
  orders(req: AccountRequest & { symbol?: string; status: 'open' | 'all'; margin_mode?: MarginMode; since_us?: TsUs; limit?: number }): Promise<Orders>;
  positions(req: AccountRequest & { symbols?: string[] }): Promise<Positions>;
  myTrades(req: AccountRequest & { symbol?: string; margin_mode?: MarginMode; since_us?: TsUs; limit?: number }): Promise<MyTrades>;
  /** Balance movements; absent for providers that do not read a ledger. */
  ledger?(req: AccountRequest & { wallet?: string; currency?: string; since_us?: TsUs; limit?: number }): Promise<Ledger>;
  /** Leverage bounds of every derivatives pair (contract 1.6.0). */
  leverageMarkets?(req: AccountRequest & { market_type?: 'swap' | 'future' }): Promise<LeverageMarkets>;
  /** Leverage set for some pairs, or for those of the open positions. */
  leverages?(req: AccountRequest & { symbols?: string[]; refresh?: boolean }): Promise<Leverages>;
  /** Sets the leverage of up to 20 pairs, one after another. */
  setLeverage?(req: AccountRequest & { symbols: string[]; leverage: number | 'max' }): Promise<LeverageResults>;
  /** Wallets funds can move between. */
  transferWallets?(req: AccountRequest): Promise<TransferWallets>;
  /** Free amounts of one transfer wallet. */
  transferBalances?(req: AccountRequest & { wallet: string; symbol?: string }): Promise<TransferBalances>;
  /** Moves funds between two wallets of the account. */
  transfer?(req: AccountRequest & { currency: string; amount: number; from: string; to: string; symbol?: string }): Promise<TransferResult>;
  /** Places an order; absent for providers that only read accounts. */
  placeOrder?(req: AccountRequest & { order: OrderRequest }): Promise<Order>;
  /**
   * An order just sent, found by its client order id among the open orders and
   * those since `since_us`; null when it is not there. NOT_SUPPORTED where the
   * exchange does not keep the id.
   */
  findOrder?(req: AccountRequest & { symbol: string; client_order_id: string; since_us: TsUs; margin_mode?: MarginMode }): Promise<Order | null>;
  /** Cancels an order; the order as the exchange reports it after, or null when it did not say. */
  cancelOrder?(req: AccountRequest & { symbol: string; order_id: string; margin_mode?: MarginMode }): Promise<Order | null>;
}

export interface MarketProvider {
  readonly id: string;
  readonly displayName: string;
  readonly kind: ProviderKind;
  /** Lower wins when several providers serve a request. */
  readonly priority: number;
  readonly moduleId?: string;
  /** Aborted when the provider is unregistered; live sources served by it stop and the topic picks again. */
  readonly removed?: AbortSignal;

  capabilities(): ProviderCapabilities;
  /** Exchange ids this provider serves, sorted. */
  exchanges(): Promise<string[]>;
  /** For a provider of '*': whether it knows the exchange at all. Absent: it takes any id. */
  knows?(exchange: string): boolean;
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
