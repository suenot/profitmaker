import type { FuturesStats } from './futuresStats';
import type { TransferAccounts, TransferBalances, TransferRequest, TransferResult } from './transfers';
import type {
  LeverageMarket,
  LeverageMarketType,
  LeverageSetting,
  SetLeverageResult,
} from './leverage';

/**
 * The contract of a server-side data provider: the built-in ccxt, the demo
 * market, or one that a module registers (for example a Rust implementation
 * wrapped in a Node.js napi binding).
 *
 * A provider is built for one request config (`create(config)`): exchange,
 * market type and keys are part of the instance, and its methods take a bare
 * `symbol`. It answers in the shape of the exchange library (`unknown`); the
 * server turns the answers into the data contract (@profitmaker/types/contract)
 * before anyone sees them. `watch(dataType, symbol)` returns the next message
 * as a `Promise`, and the host calls it in a loop.
 */

/** What the exchange can do, in the exchange library's words. */
export interface ExchangeCapabilities {
  has: Record<string, boolean | undefined>;
  symbols: string[];
  markets: string[];
  timeframes: string[];
  fees?: Record<string, unknown>;
}

/** What the exchange keeps itself for one market, instead of this server. */
export interface NativeOrders {
  /** Orders that wait for a trigger price. */
  trigger_orders: boolean;
  /** A take profit and a stop loss attached to an entry. */
  attached_tp_sl: boolean;
}

/** What a provider instance is built for. */
export interface ProviderRequestConfig {
  exchangeId: string;
  marketType?: string;
  ccxtType?: 'regular' | 'pro';
  apiKey?: string;
  secret?: string;
  password?: string;
  subAccount?: string;
  sandbox?: boolean;
}

/** Streaming data types a server provider can watch. */
export type ServerWatchDataType = 'ticker' | 'trades' | 'orderbook' | 'ohlcv' | 'balance';

/** One currency inside a single isolated margin pair wallet. */
export interface IsolatedMarginBalanceEntry {
  currency: string;
  free: number | null;
  used: number | null;
  total: number | null;
  borrowed: number | null;
  interest: number | null;
}

/** Isolated margin balances for one trading pair. */
export interface IsolatedMarginPairBalances {
  symbol: string;
  balances: IsolatedMarginBalanceEntry[];
}

/** Result of reading isolated margin balances per pair. */
export interface IsolatedBalancesResult {
  timestamp?: number;
  pairs: IsolatedMarginPairBalances[];
}

/** A live provider for one ProviderRequestConfig. */
export interface ServerProviderInstance {
  fetchTicker(symbol: string): Promise<unknown>;
  fetchOrderBook(symbol: string, limit?: number): Promise<unknown>;
  fetchTrades(symbol: string, since?: number, limit?: number): Promise<unknown[]>;
  fetchOHLCV(symbol: string, timeframe: string, since?: number, limit?: number): Promise<unknown[]>;
  /** Balances of the instance's wallet, or of `params.type` (spot, funding, future, swap...) when given. */
  fetchBalance(params?: Record<string, unknown>): Promise<unknown>;
  /** Per-pair isolated margin balances (`free`, `used`, `total`, `borrowed`, `interest`). Optional. */
  fetchIsolatedBalances?(symbol?: string): Promise<IsolatedBalancesResult>;
  /** Capabilities (`has`/symbols/markets/timeframes/fees) for discovery. */
  getCapabilities(): Promise<ExchangeCapabilities>;
  /** Full market metadata for one symbol (limits/precision), or null. */
  getMarket(symbol: string): Promise<unknown>;
  /**
   * Every market the instance knows, in ccxt's market shape (symbol, type,
   * spot/margin/swap/future flags, limits, precision). Optional: the symbol
   * list falls back to `getCapabilities().symbols` without it.
   */
  listMarkets?(): Promise<unknown[]>;
  /**
   * What `precision.price` and `precision.amount` of a market mean: a step
   * (`tick`, ccxt TICK_SIZE), a count of decimals (`decimals`) or of
   * significant digits (`significant`). Optional: without it a value above 1
   * is not trusted as a step.
   */
  precisionMode?(): Promise<'tick' | 'decimals' | 'significant'>;

  /** Await the next streaming payload for `dataType` (ohlcv needs `timeframe`). */
  watch(dataType: ServerWatchDataType, symbol: string, timeframe?: string): Promise<unknown>;
  /** Whether the underlying instance supports a given watch type. */
  supportsWatch(dataType: ServerWatchDataType): boolean;

  /**
   * Prices, funding and open interest of the derivatives market behind
   * `symbol` (#50). A spot pair resolves to its perpetual. Resolves null when
   * the exchange has no derivatives market for the pair. Optional: without it
   * the request is answered with NOT_SUPPORTED.
   */
  fetchFuturesStats?(symbol: string): Promise<FuturesStats | null>;

  /**
   * Wallets of the exchange that funds can move between (spot, funding,
   * futures...). Public: read from exchange metadata, no keys needed. Optional:
   * without it the request is answered with NOT_SUPPORTED.
   */
  transferAccounts?(): Promise<TransferAccounts>;

  /**
   * What the exchange keeps itself for a symbol. An order reaches
   * `createOrder` with `stopLossPrice` (fires against its side: a buy above, a
   * sell below) or `takeProfitPrice` (fires with it), and its attached exits
   * in `stopLoss` and `takeProfit`, only where this says so. Public: no keys
   * needed. Optional: without it `has` of getCapabilities answers for every
   * market of the exchange.
   */
  nativeOrders?(symbol: string): Promise<NativeOrders>;

  /** Optional authenticated trading; absent ⇒ provider is read-only. */
  trading?: ServerProviderTrading;

  /**
   * Release any resources (sockets, native handles). Optional. The stream layer
   * calls it when the subscription that resolved this instance stops, so a
   * provider releases that consumer's exchange-side channels here.
   */
  dispose?(): Promise<void> | void;
}

export interface ServerProviderTrading {
  createOrder(
    symbol: string,
    type: string,
    side: 'buy' | 'sell',
    amount: number,
    price?: number,
    params?: Record<string, unknown>,
  ): Promise<unknown>;
  cancelOrder(orderId: string, symbol: string, params?: Record<string, unknown>): Promise<unknown>;
  fetchMyTrades(symbol?: string, since?: number, limit?: number, params?: Record<string, unknown>): Promise<unknown[]>;
  fetchOrders(symbol?: string, since?: number, limit?: number, params?: Record<string, unknown>): Promise<unknown[]>;
  fetchOpenOrders(symbol?: string, params?: Record<string, unknown>): Promise<unknown[]>;
  fetchPositions(symbols?: string[]): Promise<unknown[]>;
  /** Account balance-movement history (deposits/withdrawals/trades/fees/transfers). */
  fetchLedger(code?: string, since?: number, limit?: number, params?: Record<string, unknown>): Promise<unknown[]>;

  /**
   * Derivative pairs with the leverage bounds the exchange publishes. Read from
   * loaded market metadata, so it covers every pair in one shot and needs no
   * private call. `marketType` filters swap vs dated futures.
   */
  leverageMarkets(marketType?: LeverageMarketType): Promise<LeverageMarket[]>;
  /**
   * Leverage currently configured on the account. Implementations should try the
   * cheapest route first (unified batch call), then per-symbol, then derive from
   * open positions — `symbols` is required for the per-symbol path.
   *
   * Values may be served from a provider-side cache; `refresh` forces a read
   * from the exchange (a write through setLeverage invalidates the pair anyway).
   */
  fetchLeverages(symbols?: string[], options?: { refresh?: boolean }): Promise<LeverageSetting[]>;
  /** Set leverage for one pair. */
  setLeverage(leverage: number, symbol: string, params?: Record<string, unknown>): Promise<SetLeverageResult>;

  /** Free balances of one wallet (a TransferAccount id); `symbol` names the pair for isolated margin. Optional. */
  fetchTransferBalances?(account: string, symbol?: string): Promise<TransferBalances>;
  /** Move funds between two wallets of the same exchange. Optional. */
  transfer?(request: TransferRequest): Promise<TransferResult>;
  /**
   * Pause in ms between two writes when leverage is set for several pairs. An exchange
   * needs one to stay under its rate limit, so the server waits 100 ms when
   * this is unset. 0 means no pause; the in-memory demo uses it.
   */
  leverageWriteDelayMs?: number;
}

/**
 * Factory registered with the ServerProviderRegistry. `create()` resolves a
 * live instance for one request config; the host caches/instantiates as needed.
 */
export interface ServerProviderFactory {
  /** Stable id: a request can pin a provider by it. */
  id: string;
  displayName: string;
  /** Exchanges this provider serves; '*' means all. */
  supportedExchanges: string[] | '*';
  /** Lower number = higher priority when several providers match an exchange. */
  priority: number;
  /**
   * What the provider serves (names of the data contract).
   * Omitted: public market data of every market, streamed when the instance
   * can watch, and no trading or account data.
   */
  capabilities?: {
    markets?: Array<'spot' | 'margin' | 'futures'>;
    /** Places orders and reads account data. */
    trading?: boolean;
  };
  create(config: ProviderRequestConfig): Promise<ServerProviderInstance> | ServerProviderInstance;
}