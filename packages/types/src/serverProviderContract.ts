import type { ExchangeCapabilities } from './providerContract';
import type { FuturesStats } from './futuresStats';
import type { TransferAccounts, TransferBalances, TransferRequest, TransferResult } from './transfers';
import type {
  LeverageMarket,
  LeverageMarketType,
  LeverageSetting,
  SetLeverageResult,
} from './leverage';

/**
 * Server-side market-data provider contract.
 *
 * This is the seam the server's /api/exchange/* routes and the Socket.IO watch
 * loop program against, so the terminal can serve data/trading from more than
 * one backend (the built-in ccxt, or a module-supplied provider — e.g. a Rust
 * implementation wrapped in a Node.js napi binding).
 *
 * NOT UNIFIED with the client `MarketDataProvider` — deliberately. Unification
 * was the default (per the design ruling: one contract if the differences are
 * cosmetic), but these two are GENUINELY ASYMMETRIC, so the asymmetry is
 * documented here in the open rather than hidden behind `any`/casts. The three
 * concrete differences:
 *
 *  1. Binding/lifecycle. The client provider is ONE instance per provider;
 *     exchange + credentials are per-CALL arguments (`params`, `creds`). The
 *     server provider is constructed PER REQUEST-CONFIG (`create(config)`), so
 *     exchange + credentials + market type are baked into the instance and the
 *     methods take a bare `symbol`. This is exactly the "server needs a
 *     per-request credentials/exchange context the client doesn't" case the
 *     ruling called out as the trigger to keep them separate + document.
 *  2. Return types. The client returns NORMALIZED domain types (Candle/Trade/
 *     OrderBook/Ticker) for the UI. The server returns RAW exchange-native
 *     payloads (`unknown`) that the routes serialize straight through; the
 *     client normalizes on receipt. Collapsing these would force a normalize
 *     step onto the server (pointless round-trip) or leak `unknown` into the
 *     client surface.
 *  3. Streaming model. The client `watch(params, onData, onError)` returns a
 *     `SubscriptionId` (callback + handle). The server `watch(dataType, symbol)`
 *     returns the NEXT payload as a `Promise` that the host loops — there is no
 *     callback registry on the server side.
 *
 * They intentionally share only the leaf data types and `ExchangeCapabilities`.
 */

/** Per-request config passed to a server provider (mirrors the wire `config`). */
export interface ProviderRequestConfig {
  exchangeId: string;
  marketType?: string;
  ccxtType?: 'regular' | 'pro';
  apiKey?: string;
  secret?: string;
  password?: string;
  sandbox?: boolean;
}

/** Streaming data types a server provider can watch. */
export type ServerWatchDataType = 'ticker' | 'trades' | 'orderbook' | 'ohlcv' | 'balance';

/**
 * A live server-side provider instance for one ProviderRequestConfig. Methods
 * return exchange-native payloads (the routes pass `data` straight through).
 * `watch` returns the next streaming payload each call; the host loops it.
 */
/**
 * Trades variants a client may ask for (#85), named after Binance's spot
 * endpoints: aggregated (`publicGetAggTrades`) or raw (`publicGetTrades`).
 * The server maps them to the endpoint of the symbol's market and drops them
 * for exchanges that have no such choice. Anything else is refused.
 */
export const FETCH_TRADES_METHODS = ['publicGetAggTrades', 'publicGetTrades'] as const;
export type FetchTradesMethod = (typeof FETCH_TRADES_METHODS)[number];
export interface FetchTradesOptions {
  fetchTradesMethod?: FetchTradesMethod;
}

export interface ServerProviderInstance {
  fetchTicker(symbol: string): Promise<unknown>;
  fetchOrderBook(symbol: string, limit?: number): Promise<unknown>;
  fetchTrades(symbol: string, since?: number, limit?: number, options?: FetchTradesOptions): Promise<unknown[]>;
  fetchOHLCV(symbol: string, timeframe: string, since?: number, limit?: number): Promise<unknown[]>;
  /** Balances of the instance's wallet, or of `params.type` (spot, funding, future, swap...) when given. */
  fetchBalance(params?: Record<string, unknown>): Promise<unknown>;
  /** Capabilities (`has`/symbols/markets/timeframes/fees) for discovery. */
  getCapabilities(): Promise<ExchangeCapabilities>;
  /** Full market metadata for one symbol (limits/precision), or null. */
  getMarket(symbol: string): Promise<unknown>;
  /**
   * Every market the instance knows, in ccxt's market shape (symbol, type,
   * spot/margin/swap/future flags, limits, precision). Optional: the v2 symbol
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
   * the exchange has no derivatives market for the pair. Optional: a provider
   * without it answers 501 on /futuresStats.
   */
  fetchFuturesStats?(symbol: string): Promise<FuturesStats | null>;

  /**
   * Wallets of the exchange that funds can move between (spot, funding,
   * futures...). Public: read from exchange metadata, no keys needed. Optional:
   * a provider without it answers 501 on /transferAccounts.
   */
  transferAccounts?(): Promise<TransferAccounts>;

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
  cancelOrder(orderId: string, symbol: string): Promise<unknown>;
  fetchMyTrades(symbol?: string, since?: number, limit?: number): Promise<unknown[]>;
  fetchOrders(symbol?: string, since?: number, limit?: number): Promise<unknown[]>;
  fetchOpenOrders(symbol?: string): Promise<unknown[]>;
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

  /** Free balances of one wallet (a TransferAccount id). Optional. */
  fetchTransferBalances?(account: string): Promise<TransferBalances>;
  /** Move funds between two wallets of the same exchange. Optional. */
  transfer?(request: TransferRequest): Promise<TransferResult>;
  /**
   * Pause in ms between two writes of one `/setLeverages` batch. An exchange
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
  /** Stable id used for explicit selection (`providerId`) and routing. */
  id: string;
  displayName: string;
  /** Exchanges this provider serves; '*' means all. */
  supportedExchanges: string[] | '*';
  /** Lower number = higher priority when several providers match an exchange. */
  priority: number;
  /**
   * What the provider serves, for the v2 registry (contract v1 names).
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

/** Public description of a registered provider (GET /api/providers/available). */
export interface AvailableProvider {
  id: string;
  displayName: string;
  exchanges: string[] | '*';
  priority: number;
  /** Set when the provider came from an installed module. */
  fromModule?: string;
}
