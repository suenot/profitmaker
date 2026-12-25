/**
 * The `demo` provider (#201): serves the invented market of
 * @profitmaker/demo-exchange through the same instance contract as ccxt, so the
 * demo mode, tests and end-to-end runs exercise the real routes and the client
 * without an exchange or real money.
 *
 * Answers keep the ccxt shapes the routes and the client already read: times in
 * ms plus ISO datetimes, an `info` object on every record. The registry creates
 * a new instance for every request and every stream, so state that must outlive
 * one request (the venue, its clock, the paper accounts) lives in the factory.
 */
import type {
  ExchangeCapabilities,
  FuturesStats,
  LeverageMarket,
  LeverageMarketType,
  LeverageSetting,
  ProviderRequestConfig,
  ServerProviderFactory,
  ServerProviderInstance,
  ServerProviderTrading,
  ServerWatchDataType,
  SetLeverageResult,
  TransferAccounts,
  TransferResult,
} from '@profitmaker/types';
import {
  DemoExchangeError,
  DemoVenue,
  TIMEFRAMES,
  US_PER_MS,
  WALLETS,
  isWalletId,
  isoFromUs,
  msFromUs,
  realClock,
  type CreateOrderRequest,
  type DemoCandle,
  type DemoClock,
  type DemoMarket,
  type DemoOrderBook,
  type DemoTicker,
  type DemoTrade,
  type LedgerEntry,
  type LedgerFilter,
  type ListFilter,
  type OrderScope,
  type PaperAccount,
  type PaperBalance,
  type PaperOrder,
  type PaperPosition,
  type PaperTrade,
  type TimeQuery,
  type WalletId,
} from '@profitmaker/demo-exchange';
import { BUILTIN_PROVIDER_PRIORITY } from './registry';
import { validateTransfer } from './transfers';
import { centralAccountOf } from './centralAccount';

export const DEMO_PROVIDER_ID = 'demo';

/** Pause between two emits of one stream, ms: the pace of a busy real feed without flooding the socket. */
export const WATCH_INTERVAL_MS: Readonly<Record<ServerWatchDataType, number>> = Object.freeze({
  ticker: 1_000,
  orderbook: 250,
  trades: 500,
  ohlcv: 1_000,
  balance: 1_000,
});

/** Depth of a streamed order book; REST callers choose their own. */
export const STREAM_BOOK_DEPTH = 100;
/** Trades the first `watch('trades')` call returns, like the backlog a real feed sends on connect. */
export const STREAM_FIRST_TRADES = 100;
/** Most trades one later call returns; the rest come with the next call. */
const STREAM_TRADES_BATCH = 1_000;

const WATCH_TYPES: ReadonlySet<string> = new Set(Object.keys(WATCH_INTERVAL_MS));

/** Config market types that trade from the futures wallet; every other type trades spot. */
const DERIVATIVE_MARKET_TYPES: ReadonlySet<string> = new Set(['swap', 'future', 'futures', 'linear', 'inverse', 'delivery']);

/** Order params of trailing orders, which the paper account does not run (the server keeps trailing stops itself). */
const TRAILING_PARAMS = ['trailingPercent', 'trailingAmount', 'trailingTriggerPrice'] as const;

/** What the demo venue offers, in ccxt `has` terms. It has no streams of orders, fills or positions. */
const DEMO_HAS: Readonly<Record<string, boolean>> = Object.freeze({
  spot: true,
  margin: false,
  swap: true,
  future: true,
  option: false,
  fetchMarkets: true,
  fetchTicker: true,
  fetchOrderBook: true,
  fetchTrades: true,
  fetchOHLCV: true,
  fetchBalance: true,
  createOrder: true,
  createTriggerOrder: true,
  createStopOrder: true,
  createStopLossOrder: true,
  createTakeProfitOrder: true,
  createOrderWithTakeProfitAndStopLoss: true,
  createTrailingPercentOrder: false,
  createTrailingAmountOrder: false,
  cancelOrder: true,
  fetchOrders: true,
  fetchOpenOrders: true,
  fetchMyTrades: true,
  fetchPositions: true,
  fetchLedger: true,
  fetchLeverage: true,
  fetchLeverages: true,
  setLeverage: true,
  fetchFundingRate: true,
  fetchFundingInterval: true,
  fetchFundingRateHistory: false,
  fetchOpenInterest: true,
  transfer: true,
  watchTicker: true,
  watchOrderBook: true,
  watchTrades: true,
  watchOHLCV: true,
  watchBalance: true,
  watchOrders: false,
  watchMyTrades: false,
  watchPositions: false,
  unWatchOrders: false,
  unWatchMyTrades: false,
  unWatchPositions: false,
});

/** Waits `ms`; rejects with the disposed error as soon as `signal` aborts. */
export type DemoSleep = (ms: number, signal: AbortSignal) => Promise<void>;

export const abortableSleep: DemoSleep = (ms, signal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(disposedError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(disposedError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

export interface DemoProviderOptions {
  /** Venue clock; real time by default. A frozen clock makes every answer and every stream repeat. */
  clock?: DemoClock;
  /** Seed of the invented market, an integer from 0 to 4294967295; the venue default otherwise. */
  seed?: number;
  /** Paper accounts kept in memory, the least recently used dropped first; the venue default otherwise. */
  maxAccounts?: number;
  /** Stream pacing; tests inject a fake one. */
  sleep?: DemoSleep;
}

/** The demo factory builds its instances synchronously. */
export interface DemoProviderFactory extends ServerProviderFactory {
  create(config: ProviderRequestConfig): ServerProviderInstance;
}

/**
 * One venue per factory: the registry creates an instance per request, so the
 * paper accounts live in the factory and last as long as the process.
 */
export function createDemoProviderFactory(options: DemoProviderOptions = {}): DemoProviderFactory {
  const venue = new DemoVenue({
    clock: options.clock ?? realClock(),
    ...(options.seed === undefined ? {} : { seed: options.seed }),
    ...(options.maxAccounts === undefined ? {} : { maxAccounts: options.maxAccounts }),
  });
  const sleep = options.sleep ?? abortableSleep;
  return {
    id: DEMO_PROVIDER_ID,
    displayName: 'Demo (invented data)',
    supportedExchanges: '*',
    priority: BUILTIN_PROVIDER_PRIORITY,
    capabilities: { markets: ['spot', 'futures'], trading: true },
    create: (config) => createDemoInstance(venue, sleep, config),
  };
}

interface StreamState {
  started: boolean;
  /** Time of the newest trade already sent, µs. */
  tradesCursorUs?: number;
  /** Ids of the sent trades at `tradesCursorUs`: the venue repeats them, because `sinceUs` is inclusive. */
  tradesAtCursor: Set<string>;
  /** Fingerprint of the last balance sent. */
  balance?: string;
}

/**
 * The name of a paper account. A config resolved from a central account (`accountId`) is
 * named by that id, so the read and trade keys of the account reach one paper account.
 * Inline keys name their own accounts by the key, secret and passphrase together; the two
 * kinds never share an account. The venue hashes the name and never keeps it.
 */
function paperIdentity(config: ProviderRequestConfig): string {
  const central = centralAccountOf(config);
  return JSON.stringify(
    central === undefined ? ['inline', config.apiKey ?? '', config.secret ?? '', config.password ?? ''] : ['central', central],
  );
}

function createDemoInstance(venue: DemoVenue, sleep: DemoSleep, config: ProviderRequestConfig): ServerProviderInstance {
  const data = venue.marketData(config.exchangeId);
  const wallet: WalletId = DERIVATIVE_MARKET_TYPES.has((config.marketType ?? '').trim().toLowerCase()) ? 'future' : 'spot';
  const scope: OrderScope = wallet === 'future' ? 'derivatives' : 'spot';
  // Callers without keys or an account id share one paper account per exchange.
  const identity = paperIdentity(config);
  // A stream follows whichever paper account the venue holds now.
  const currentAccount = (): PaperAccount => venue.account(config.exchangeId, identity);
  // A request keeps the paper account it started on. If the venue drops that account
  // mid-request, the rest of the request is refused instead of writing to the fresh
  // account that replaced it.
  let bound: PaperAccount | undefined;
  const account = (): PaperAccount => {
    if (bound === undefined) return (bound = currentAccount());
    if (venue.findAccount(config.exchangeId, identity) !== bound) {
      throw new DemoExchangeError('OperationRejected', 'the paper account was reset during this request; repeat the request');
    }
    return bound;
  };
  const lifetime = new AbortController();
  const streams = new Map<string, StreamState>();

  const pause = async (ms: number): Promise<void> => {
    await sleep(ms, lifetime.signal);
    // An injected sleep may resolve after the abort; the stream must stop anyway.
    if (lifetime.signal.aborted) throw disposedError();
  };

  const tickerNow = (symbol: string) => {
    const now = data.nowUs();
    return toTicker(data.ticker(symbol, now), data.market(symbol, now));
  };

  const nextTrades = async (state: StreamState, symbol: string): Promise<unknown[]> => {
    if (state.tradesCursorUs === undefined) {
      const backlog = data.trades(symbol, { limit: STREAM_FIRST_TRADES });
      advanceCursor(state, backlog, data.nowUs());
      return backlog.map(toTrade);
    }
    for (;;) {
      const fresh = data
        .trades(symbol, { sinceUs: state.tradesCursorUs, limit: STREAM_TRADES_BATCH })
        .filter((trade) => !state.tradesAtCursor.has(trade.id));
      if (fresh.length > 0) {
        advanceCursor(state, fresh, state.tradesCursorUs);
        return fresh.map(toTrade);
      }
      await pause(WATCH_INTERVAL_MS.trades);
    }
  };

  const nextBalance = async (state: StreamState): Promise<unknown> => {
    for (;;) {
      const now = data.nowUs();
      const balance = currentAccount().balance(wallet, now);
      const fingerprint = JSON.stringify(balance);
      if (fingerprint !== state.balance) {
        state.balance = fingerprint;
        return toBalance(balance, now);
      }
      await pause(WATCH_INTERVAL_MS.balance);
    }
  };

  const trading: ServerProviderTrading = {
    // Paper writes stay in memory, so there is no exchange rate limit to pace for.
    leverageWriteDelayMs: 0,
    async createOrder(symbol, type, side, amount, price, params = {}) {
      refuseTrailingOrder(params);
      const request: CreateOrderRequest = { symbol, type, side, amount, ...triggerOf(side, params) };
      if (price !== undefined) request.price = price;
      const timeInForce = textParam(params, 'timeInForce');
      if (timeInForce) request.timeInForce = timeInForce;
      if (params.postOnly === true) request.postOnly = true;
      if (params.reduceOnly === true) request.reduceOnly = true;
      const leverage = numParam(params.leverage ?? params.lev);
      if (leverage !== undefined) request.leverage = leverage;
      const clientOrderId = textParam(params, 'clientOrderId') ?? textParam(params, 'newClientOrderId');
      if (clientOrderId) request.clientOrderId = clientOrderId;
      return toOrder(account().createOrder(request));
    },
    async cancelOrder(orderId, symbol) {
      return toOrder(account().cancelOrder(orderId, symbol));
    },
    async fetchMyTrades(symbol, since, limit) {
      return account().myTrades(listFilter(scope, symbol, since, limit)).map(toMyTrade);
    },
    async fetchOrders(symbol, since, limit) {
      return account().orders(listFilter(scope, symbol, since, limit)).map(toOrder);
    },
    async fetchOpenOrders(symbol) {
      return account().openOrders(listFilter(scope, symbol)).map(toOrder);
    },
    async fetchPositions(symbols) {
      return account().positions(symbols).map(toPosition);
    },
    async fetchLedger(code, since, limit, params = {}) {
      const filter: LedgerFilter = { wallet: walletParam(params) ?? wallet };
      if (code?.trim()) filter.code = code.trim().toUpperCase();
      if (since !== undefined) filter.sinceUs = usFromMs(since);
      if (limit !== undefined) filter.limit = limit;
      return account().ledger(filter).map(toLedgerEntry);
    },
    async leverageMarkets(marketType?: LeverageMarketType): Promise<LeverageMarket[]> {
      return data
        .markets()
        .filter((market) => market.contract && market.active && (marketType === undefined || market.type === marketType))
        .map((market) => ({
          symbol: market.symbol,
          marketType: market.type as LeverageMarketType,
          maxLeverage: market.maxLeverage,
          minLeverage: 1,
        }))
        .sort(bySymbol);
    },
    async fetchLeverages(symbols): Promise<LeverageSetting[]> {
      return account()
        .leverages(symbols)
        .map((setting) => ({
          symbol: setting.symbol,
          leverage: setting.leverage,
          longLeverage: setting.leverage,
          shortLeverage: setting.leverage,
          marginMode: 'cross',
          source: 'fetchLeverages',
        }));
    },
    async setLeverage(leverage, symbol): Promise<SetLeverageResult> {
      try {
        const outcome = account().setLeverage(leverage, symbol);
        return outcome.unchanged
          ? { symbol, leverage, success: true, unchanged: true, message: `Already at ${leverage}x` }
          : { symbol, leverage, success: true, message: `Set to ${leverage}x` };
      } catch (error) {
        if (error instanceof DemoExchangeError) return { symbol, leverage, success: false, message: error.message.slice(0, 160) };
        throw error;
      }
    },
    async fetchTransferBalances(accountId) {
      if (!isWalletId(accountId)) throw new DemoExchangeError('BadRequest', `Unknown account: ${accountId}`);
      return account().walletFree(accountId);
    },
    async transfer(request): Promise<TransferResult> {
      const problem = validateTransfer(request, transferAccounts());
      if (problem) throw new DemoExchangeError('BadRequest', problem);
      // validateTransfer only lets through ids from WALLETS.
      const record = account().transfer({
        code: request.code.trim().toUpperCase(),
        amount: request.amount,
        from: request.fromAccount as WalletId,
        to: request.toAccount as WalletId,
      });
      return {
        id: record.id,
        status: record.status,
        code: record.code,
        amount: record.amount,
        fromAccount: record.from,
        toAccount: record.to,
        timestampUs: record.tsUs,
      };
    },
  };

  return {
    async fetchTicker(symbol) {
      return tickerNow(symbol);
    },
    async fetchOrderBook(symbol, limit) {
      return toOrderBook(data.orderBook(symbol, limit));
    },
    async fetchTrades(symbol, since, limit) {
      return data.trades(symbol, timeQuery(since, limit)).map(toTrade);
    },
    async fetchOHLCV(symbol, timeframe, since, limit) {
      return data.ohlcv(symbol, timeframe, timeQuery(since, limit)).map(toCandle);
    },
    async fetchBalance(params = {}) {
      const now = data.nowUs();
      return toBalance(account().balance(walletParam(params) ?? wallet, now), now);
    },
    async getCapabilities(): Promise<ExchangeCapabilities> {
      const markets = data.markets();
      const symbols = markets.map((market) => market.symbol).sort();
      const sample = markets.find((market) => market.contract === (wallet === 'future')) ?? markets[0];
      return {
        has: { ...DEMO_HAS },
        symbols,
        markets: [...symbols],
        timeframes: [...TIMEFRAMES],
        fees: sample
          ? { trading: { tierBased: false, percentage: true, maker: sample.maker, taker: sample.taker } }
          : {},
      };
    },
    async listMarkets() {
      return data.markets().map(toMarket);
    },
    async precisionMode() {
      // The venue reports steps, as ccxt does in TICK_SIZE mode.
      return 'tick' as const;
    },
    async getMarket(symbol) {
      try {
        return toMarket(data.market(symbol));
      } catch (error) {
        if (error instanceof DemoExchangeError && error.name === 'BadSymbol') return null;
        throw error;
      }
    },
    async fetchFuturesStats(symbol): Promise<FuturesStats | null> {
      const stats = data.futuresStats(symbol);
      return stats ? { ...stats, unsupported: [...stats.unsupported], failed: [...stats.failed] } : null;
    },
    async transferAccounts() {
      return transferAccounts();
    },
    trading,
    supportsWatch(dataType) {
      return WATCH_TYPES.has(dataType);
    },
    async watch(dataType, symbol, timeframe) {
      if (lifetime.signal.aborted) throw disposedError();
      if (!WATCH_TYPES.has(dataType)) throw new DemoExchangeError('NotSupported', `demo does not support watching ${dataType}`);
      if (dataType === 'ohlcv') {
        if (!timeframe) throw new Error('Timeframe is required for OHLCV subscription');
        // NotSupported ends the stream; the venue's BadRequest would be retried forever.
        if (!TIMEFRAMES.includes(timeframe)) {
          throw new DemoExchangeError('NotSupported', `demo venue does not support ${timeframe} candles`);
        }
      }
      const key = `${dataType}|${symbol}|${timeframe ?? ''}`;
      let state = streams.get(key);
      if (!state) {
        state = { started: false, tradesAtCursor: new Set() };
        streams.set(key, state);
      }
      // The first call answers at once, like the snapshot a real feed sends on subscribe.
      if (state.started) await pause(WATCH_INTERVAL_MS[dataType]);
      state.started = true;
      switch (dataType) {
        case 'ticker':
          return tickerNow(symbol);
        case 'orderbook':
          return toOrderBook(data.orderBook(symbol, STREAM_BOOK_DEPTH));
        case 'ohlcv':
          return data.ohlcv(symbol, timeframe ?? '', { limit: 1 }).map(toCandle);
        case 'trades':
          return nextTrades(state, symbol);
        case 'balance':
          return nextBalance(state);
        default:
          throw new DemoExchangeError('NotSupported', `demo does not support watching ${String(dataType)}`);
      }
    },
    dispose() {
      lifetime.abort();
      streams.clear();
    },
  };
}

function disposedError(): Error {
  return new Error('Provider instance disposed');
}

function transferAccounts(): TransferAccounts {
  return { supported: true, accounts: WALLETS.map(({ id, label }) => ({ id, label })) };
}

function refuseTrailingOrder(params: Record<string, unknown>): void {
  const trailing = TRAILING_PARAMS.find((key) => params[key] !== undefined && params[key] !== null);
  if (trailing) {
    throw new DemoExchangeError('NotSupported', `the demo paper account does not run trailing orders (${trailing})`);
  }
}

const numParam = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
const levelOf = (v: unknown): number | undefined => (v !== null && typeof v === 'object' ? numParam((v as Record<string, unknown>).triggerPrice) : numParam(v));

/**
 * The ccxt trigger params of an order, as the paper account takes them:
 * - `triggerPrice` (or `stopPrice`) with an optional `triggerDirection` (above, below);
 * - `stopLossPrice` and `takeProfitPrice` alone: a trigger in ccxt's sense, a stop loss
 *   fires against the side (a sell below, a buy above), a take profit with it;
 * - `stopLoss` and `takeProfit` ({ triggerPrice }): attached to the entry, placed for what fills.
 */
function triggerOf(side: string, params: Record<string, unknown>): Partial<CreateOrderRequest> {
  const out: Partial<CreateOrderRequest> = {};
  const trigger = numParam(params.triggerPrice) ?? numParam(params.stopPrice);
  const stopLoss = numParam(params.stopLossPrice);
  const takeProfit = numParam(params.takeProfitPrice);
  const sell = side === 'sell';
  if (trigger !== undefined) {
    out.triggerPrice = trigger;
    const dir = textParam(params, 'triggerDirection')?.toLowerCase();
    if (dir) out.triggerDirection = dir === 'up' || dir === 'ascending' || dir === 'rise' ? 'above' : dir === 'down' || dir === 'descending' || dir === 'fall' ? 'below' : dir;
  } else if (stopLoss !== undefined) {
    out.triggerPrice = stopLoss;
    out.triggerDirection = sell ? 'below' : 'above';
  } else if (takeProfit !== undefined) {
    out.triggerPrice = takeProfit;
    out.triggerDirection = sell ? 'above' : 'below';
  }
  const tp = levelOf(params.takeProfit);
  const sl = levelOf(params.stopLoss);
  if (tp !== undefined) out.takeProfitPrice = tp;
  if (sl !== undefined) out.stopLossPrice = sl;
  return out;
}

function textParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * The wallet a ccxt-style `params.type` names: spot, funding (or fund), or the
 * derivatives wallet (future, futures, swap, linear). Undefined without one; a
 * wallet the paper account does not have is refused.
 */
function walletParam(params: Record<string, unknown>): WalletId | undefined {
  const type = textParam(params, 'type')?.toLowerCase();
  if (!type) return undefined;
  if (type === 'spot') return 'spot';
  if (type === 'funding' || type === 'fund') return 'funding';
  if (type === 'future' || type === 'futures' || type === 'swap' || type === 'linear') return 'future';
  throw new DemoExchangeError('NotSupported', `the demo paper account has no ${type} wallet`);
}

/** ccxt callers give `since` in ms; the venue reads µs. */
function usFromMs(ms: number): number {
  if (!Number.isFinite(ms)) throw new DemoExchangeError('BadRequest', `since must be a time in ms, got ${ms}`);
  return Math.trunc(ms) * US_PER_MS;
}

function timeQuery(since?: number, limit?: number): TimeQuery {
  const query: TimeQuery = {};
  if (since !== undefined) query.sinceUs = usFromMs(since);
  if (limit !== undefined) query.limit = limit;
  return query;
}

/** With a symbol the symbol picks the market, as on ccxt; without one the instance's market type does. */
function listFilter(scope: OrderScope, symbol?: string, since?: number, limit?: number): ListFilter {
  const filter: ListFilter = symbol ? { symbol } : { scope };
  if (since !== undefined) filter.sinceUs = usFromMs(since);
  if (limit !== undefined) filter.limit = limit;
  return filter;
}

function advanceCursor(state: StreamState, trades: readonly DemoTrade[], emptyCursorUs: number | undefined): void {
  const newest = trades.at(-1);
  if (!newest) {
    if (state.tradesCursorUs === undefined) state.tradesCursorUs = emptyCursorUs;
    return;
  }
  const atNewest = trades.filter((trade) => trade.tsUs === newest.tsUs).map((trade) => trade.id);
  if (state.tradesCursorUs === newest.tsUs) {
    for (const id of atNewest) state.tradesAtCursor.add(id);
  } else {
    state.tradesCursorUs = newest.tsUs;
    state.tradesAtCursor = new Set(atNewest);
  }
}

function bySymbol(a: { symbol: string }, b: { symbol: string }): number {
  return a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0;
}

function roundTo(value: number, decimals: number): number {
  return Number(value.toFixed(Math.min(Math.max(decimals, 0), 100)));
}

function ratio(part: number, whole: number): number | undefined {
  const base = Math.abs(whole);
  return base > 0 ? roundTo(part / base, 8) : undefined;
}

function toTicker(ticker: DemoTicker, market: DemoMarket) {
  return {
    symbol: ticker.symbol,
    timestamp: msFromUs(ticker.tsUs),
    datetime: isoFromUs(ticker.tsUs),
    high: ticker.high,
    low: ticker.low,
    bid: ticker.bid,
    bidVolume: ticker.bidVolume,
    ask: ticker.ask,
    askVolume: ticker.askVolume,
    vwap: ticker.vwap,
    open: ticker.open,
    close: ticker.close,
    last: ticker.last,
    change: ticker.change,
    percentage: ticker.percentage,
    average: roundTo((ticker.open + ticker.close) / 2, market.priceDecimals + 1),
    baseVolume: ticker.baseVolume,
    quoteVolume: ticker.quoteVolume,
    info: {},
  };
}

function toOrderBook(book: DemoOrderBook) {
  return {
    symbol: book.symbol,
    bids: book.bids.map(([price, amount]) => [price, amount]),
    asks: book.asks.map(([price, amount]) => [price, amount]),
    timestamp: msFromUs(book.tsUs),
    datetime: isoFromUs(book.tsUs),
    nonce: book.nonce,
  };
}

function toTrade(trade: DemoTrade) {
  return {
    id: trade.id,
    timestamp: msFromUs(trade.tsUs),
    datetime: isoFromUs(trade.tsUs),
    symbol: trade.symbol,
    side: trade.side,
    price: trade.price,
    amount: trade.amount,
    cost: trade.cost,
    fees: [],
    info: {},
  };
}

function toCandle(candle: DemoCandle): number[] {
  return [msFromUs(candle[0]), candle[1], candle[2], candle[3], candle[4], candle[5]];
}

function toBalance(balances: Record<string, PaperBalance>, atUs: number) {
  const free: Record<string, number> = {};
  const used: Record<string, number> = {};
  const total: Record<string, number> = {};
  const byCode: Record<string, PaperBalance> = {};
  for (const code of Object.keys(balances).sort()) {
    const balance = balances[code];
    if (!balance) continue;
    free[code] = balance.free;
    used[code] = balance.used;
    total[code] = balance.total;
    byCode[code] = { free: balance.free, used: balance.used, total: balance.total };
  }
  return { info: {}, timestamp: msFromUs(atUs), datetime: isoFromUs(atUs), free, used, total, ...byCode };
}

function toOrder(order: PaperOrder) {
  const fee = { cost: order.fee.cost, currency: order.fee.currency };
  return {
    id: order.id,
    clientOrderId: order.clientOrderId,
    timestamp: msFromUs(order.tsUs),
    datetime: isoFromUs(order.tsUs),
    lastTradeTimestamp: order.lastTradeTsUs === undefined ? undefined : msFromUs(order.lastTradeTsUs),
    lastUpdateTimestamp: msFromUs(order.lastUpdateTsUs),
    symbol: order.symbol,
    type: order.type,
    timeInForce: order.timeInForce,
    postOnly: order.postOnly,
    reduceOnly: order.reduceOnly,
    side: order.side,
    // ccxt reports a market order's price as its average fill price.
    price: order.price ?? (order.type === 'market' ? order.average : undefined),
    average: order.average,
    amount: order.amount,
    filled: order.filled,
    remaining: order.remaining,
    cost: order.cost,
    status: order.status,
    fee,
    fees: [{ ...fee }],
    trades: [],
    triggerPrice: order.triggerPrice,
    stopPrice: order.triggerPrice,
    takeProfitPrice: order.takeProfitPrice,
    stopLossPrice: order.stopLossPrice,
    info: order.triggerDirection ? { triggerDirection: order.triggerDirection } : {},
  };
}

function toMyTrade(trade: PaperTrade) {
  const fee = { cost: trade.fee.cost, currency: trade.fee.currency, rate: trade.fee.rate };
  return {
    id: trade.id,
    order: trade.orderId,
    timestamp: msFromUs(trade.tsUs),
    datetime: isoFromUs(trade.tsUs),
    symbol: trade.symbol,
    type: trade.type,
    side: trade.side,
    takerOrMaker: trade.takerOrMaker,
    price: trade.price,
    amount: trade.amount,
    cost: trade.cost,
    fee,
    fees: [{ ...fee }],
    // Realized PnL of a closing fill, where Binance futures report it.
    info: trade.realizedPnl === undefined ? {} : { realizedPnl: trade.realizedPnl },
  };
}

function toPosition(position: PaperPosition) {
  return {
    symbol: position.symbol,
    timestamp: msFromUs(position.tsUs),
    datetime: isoFromUs(position.tsUs),
    contracts: position.contracts,
    contractSize: position.contractSize,
    side: position.side,
    notional: position.notional,
    leverage: position.leverage,
    unrealizedPnl: position.unrealizedPnl,
    entryPrice: position.entryPrice,
    markPrice: position.markPrice,
    liquidationPrice: position.liquidationPrice,
    marginMode: position.marginMode,
    hedged: false,
    initialMargin: position.initialMargin,
    initialMarginPercentage: ratio(position.initialMargin, position.notional),
    maintenanceMargin: position.maintenanceMargin,
    maintenanceMarginPercentage: ratio(position.maintenanceMargin, position.notional),
    percentage: position.percentage,
    info: {},
  };
}

function toLedgerEntry(entry: LedgerEntry) {
  return {
    id: entry.id,
    info: {},
    timestamp: msFromUs(entry.tsUs),
    datetime: isoFromUs(entry.tsUs),
    direction: entry.direction,
    account: entry.wallet,
    referenceId: entry.referenceId,
    referenceAccount: entry.referenceWallet,
    type: entry.type,
    currency: entry.code,
    amount: entry.amount,
    before: entry.before,
    after: entry.after,
    status: 'ok',
  };
}

function toMarket(market: DemoMarket) {
  const contract = market.contract;
  return {
    id: market.id,
    symbol: market.symbol,
    base: market.base,
    quote: market.quote,
    settle: market.settle,
    baseId: market.base,
    quoteId: market.quote,
    settleId: market.settle,
    type: market.type,
    spot: market.type === 'spot',
    margin: false,
    swap: market.type === 'swap',
    future: market.type === 'future',
    option: false,
    active: market.active,
    contract,
    linear: contract ? true : undefined,
    inverse: contract ? false : undefined,
    taker: market.taker,
    maker: market.maker,
    contractSize: contract ? 1 : undefined,
    expiry: market.expiryUs === undefined ? undefined : msFromUs(market.expiryUs),
    expiryDatetime: market.expiryUs === undefined ? undefined : isoFromUs(market.expiryUs),
    precision: { amount: market.step, price: market.tick },
    limits: {
      amount: { min: market.step, max: undefined },
      price: { min: market.tick, max: undefined },
      cost: { min: market.minCost, max: undefined },
      leverage: { min: contract ? 1 : undefined, max: market.maxLeverage },
    },
    info: {},
  };
}
