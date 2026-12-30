import type { NativeOrders, ServerProviderFactory, ServerProviderInstance, ServerWatchDataType } from '@profitmaker/types';
import {
  msFromUs,
  nowUs,
  usFromMs,
  type Market,
  type ProviderCapabilities,
  type ProviderKind,
  type TsUs,
} from '@profitmaker/types/contract';
import { carriesClientOrderId, clientOrderIdParams, exchangeOrderId, sameClientOrderId } from './clientOrderId';
import { canonicalExchangeId, venueOf } from '../services/exchangeIds';
import { ContractError } from './errors';
import { contractKind, LEVERAGE_WRITE_DELAY_MS, orderCarriesLeverage, orderLeverageParams, toLeverageMarket, toLeverageSetting } from './leverage';
import { balanceParamsFor, validateTransfer } from '../providers/transfers';
import { marginOrderCapabilities } from '../providers/marginOrders';
import { STREAM_BOOK_DEPTH } from './book';
import {
  inMarket,
  toBalances,
  toCandles,
  toFuturesStats,
  toLedgerEntry,
  toMarketInfo,
  toMyTrade,
  toOrder,
  toOrderBook,
  toPosition,
  toTicker,
  toTrades,
} from './normalize';
import type { AccountApi, AccountRequest, MarketProvider, StreamRequest, StreamUpdate } from './provider';

/** What the exchange keeps itself, from ccxt's `has`: trigger orders, and a take profit and stop loss attached to an entry. */
export function nativeOrders(has: Record<string, unknown> | undefined): NativeOrders {
  const yes = (k: string) => has?.[k] === true || has?.[k] === 'emulated';
  return { trigger_orders: yes('createStopLossOrder') && yes('createTakeProfitOrder'), attached_tp_sl: yes('createOrderWithTakeProfitAndStopLoss') };
}

/** The provider's own word for a market; `has` speaks of the whole exchange and serves the providers that say no more. */
const nativeOrdersOf = async (inst: ServerProviderInstance, symbol: string): Promise<NativeOrders> =>
  (await inst.nativeOrders?.(symbol)) ?? nativeOrders((await inst.getCapabilities()).has);

export interface AdapterOptions {
  kind: ProviderKind;
  moduleId?: string;
  /** Exchange ids for a provider that serves '*'. */
  allExchanges: () => string[];
  /** Aborted when the provider's registration is removed; its live streams end with it. */
  removed?: AbortSignal;
  now?: () => TsUs;
}

const WATCH_TYPE: Record<StreamRequest['type'], ServerWatchDataType> = {
  ticker: 'ticker',
  orderbook: 'orderbook',
  trades: 'trades',
  candles: 'ohlcv',
};

const ALL_MARKETS: Market[] = ['spot', 'margin', 'futures'];
/** How many recent orders of a pair are read to find one just sent. */
const RECENT_ORDERS = 50;

/** Resolve with the promise, or reject when the signal aborts first. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  promise.catch(() => undefined); // the losing promise must not become an unhandled rejection
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function capabilitiesOf(factory: ServerProviderFactory): ProviderCapabilities {
  const markets = factory.capabilities?.markets ?? ALL_MARKETS;
  const trading = factory.capabilities?.trading === true;
  const pushed = { fetch: true, stream: 'push' as const };
  const fetched = { fetch: true, stream: null };
  return {
    exchanges: factory.supportedExchanges === '*' ? '*' : [...factory.supportedExchanges].sort(),
    markets: [...markets],
    data: {
      ticker: pushed,
      orderbook: pushed,
      trades: pushed,
      candles: pushed,
      futures_stats: fetched,
      ...(trading ? { balances: fetched, orders: fetched, positions: fetched, my_trades: fetched, ledger: fetched, leverage: fetched, transfers: fetched } : {}),
    },
    trading,
  };
}

/**
 * A provider factory (ccxt, demo, a module's provider) as a
 * {@link MarketProvider}: the same instances, answers normalized to contract v1.
 */
export function fromServerFactory(factory: ServerProviderFactory, options: AdapterOptions): MarketProvider {
  const now = options.now ?? nowUs;
  const caps = capabilitiesOf(factory);

  const instance = (exchange: string, market: Market, ccxtType: 'regular' | 'pro' = 'regular'): Promise<ServerProviderInstance> =>
    Promise.resolve(factory.create({ exchangeId: exchange, marketType: market, ccxtType }));

  const tradingOf = async (req: AccountRequest) => {
    const inst = await factory.create({ ...req.config, exchangeId: req.exchange, marketType: req.market ?? req.config.marketType });
    if (!inst.trading) throw ContractError.of('NOT_SUPPORTED', `provider ${factory.id} has no account data`);
    return { inst, trading: inst.trading };
  };

  const account: AccountApi = {
    async balances(req) {
      const inst = await factory.create({ ...req.config, exchangeId: req.exchange, marketType: req.market ?? req.config.marketType });
      if (req.wallet === 'isolated') {
        if (!inst.fetchIsolatedBalances) {
          throw ContractError.of('NOT_SUPPORTED', `provider ${factory.id} does not read isolated margin balances`);
        }
        const isolated = await inst.fetchIsolatedBalances(req.symbol);
        const tsUs =
          isolated.timestamp !== undefined && Number.isFinite(isolated.timestamp) && isolated.timestamp >= 0
            ? usFromMs(isolated.timestamp)
            : now();
        const pairs = isolated.pairs.map((p) => ({
          symbol: p.symbol,
          balances: p.balances.map((b) => ({
            currency: b.currency,
            free: b.free,
            used: b.used,
            total: b.total,
            borrowed: b.borrowed,
            interest: b.interest,
          })),
        }));
        const matched = req.symbol ? pairs.find((p) => p.symbol === req.symbol) : undefined;
        return {
          account_id: req.accountId,
          exchange: req.exchange,
          wallet: 'isolated',
          ...(req.symbol ? { symbol: req.symbol } : {}),
          ts_us: tsUs,
          ts_precision: 'ms',
          balances: matched ? matched.balances : [],
          pairs,
        };
      }
      // The wallet goes to the exchange as ccxt's `type`; cross margin needs margin + marginMode, and without one the instance reads its market wallet.
      const params =
        req.wallet === 'cross' || req.wallet === 'cross_margin'
          ? balanceParamsFor(req.wallet)
          : req.wallet
            ? { type: req.wallet }
            : undefined;
      const raw = await inst.fetchBalance(params);
      return toBalances(raw as Record<string, unknown>, req.accountId, req.exchange, req.wallet ?? null, now());
    },
    async orders(req) {
      const { trading } = await tradingOf(req);
      const params = req.margin_mode ? { marginMode: req.margin_mode } : undefined;
      const raw =
        req.status === 'open'
          ? await (params ? trading.fetchOpenOrders(req.symbol, params) : trading.fetchOpenOrders(req.symbol))
          : await (params
              ? trading.fetchOrders(req.symbol, req.since_us === undefined ? undefined : msFromUs(req.since_us), req.limit, params)
              : trading.fetchOrders(req.symbol, req.since_us === undefined ? undefined : msFromUs(req.since_us), req.limit));
      const scope = { exchange: req.exchange, market: req.market ?? 'spot' };
      const at = now();
      const orders = raw
        .map((o) => toOrder(o as Record<string, unknown>, scope, at))
        .filter((o) => o !== null)
        .sort((a, b) => a.ts_us - b.ts_us);
      return { account_id: req.accountId, orders };
    },
    async positions(req) {
      const { trading } = await tradingOf(req);
      const scope = { exchange: req.exchange, market: req.market ?? 'futures' };
      const at = now();
      const positions = (await trading.fetchPositions(req.symbols))
        .map((p) => toPosition(p as Record<string, unknown>, scope, at))
        .filter((p) => p !== null);
      return { account_id: req.accountId, positions };
    },
    async myTrades(req) {
      const { trading } = await tradingOf(req);
      const scope = { exchange: req.exchange, market: req.market ?? 'spot' };
      const params = req.margin_mode ? { marginMode: req.margin_mode } : undefined;
      const since = req.since_us === undefined ? undefined : msFromUs(req.since_us);
      const trades = (await (params ? trading.fetchMyTrades(req.symbol, since, req.limit, params) : trading.fetchMyTrades(req.symbol, since, req.limit)))
        .map((t) => toMyTrade(t as Record<string, unknown>, scope))
        .filter((t) => t !== null)
        .sort((a, b) => a.ts_us - b.ts_us);
      return { account_id: req.accountId, trades };
    },
    async ledger(req) {
      const { trading } = await tradingOf(req);
      const at = now();
      const raw = await trading.fetchLedger(
        req.currency,
        req.since_us === undefined ? undefined : msFromUs(req.since_us),
        req.limit,
        req.wallet ? { type: req.wallet } : undefined,
      );
      const entries = raw
        .map((e) => toLedgerEntry(e as Record<string, unknown>, at))
        .filter((e) => e !== null)
        .sort((a, b) => a.ts_us - b.ts_us);
      return { account_id: req.accountId, exchange: req.exchange, entries };
    },
    async placeOrder(req) {
      const { inst, trading } = await tradingOf(req);
      const o = req.order;
      const params: Record<string, unknown> = {};
      if (o.reduce_only) params.reduceOnly = true;
      if (o.post_only) params.postOnly = true;
      if (o.time_in_force) params.timeInForce = o.time_in_force;
      if (o.client_order_id) Object.assign(params, clientOrderIdParams(req.exchange, req.market ?? 'spot', o.client_order_id));
      if (o.trigger_price !== undefined || o.take_profit || o.stop_loss) {
        const can = await nativeOrdersOf(inst, o.symbol);
        if (o.trigger_price !== undefined) {
          if (!can.trigger_orders) {
            throw ContractError.of(
              'NOT_SUPPORTED',
              req.market === 'margin'
                ? `${req.exchange} does not support trigger orders on margin. The order was not sent.`
                : `${req.exchange} does not keep trigger orders; conditional.create keeps one on the server`,
            );
          }
          // ccxt places triggers through stopLossPrice and takeProfitPrice: a stop loss fires against
          // the order's side (a buy above, a sell below), a take profit with it.
          const breakout = (o.side === 'buy') === (o.trigger_when === 'above');
          params[breakout ? 'stopLossPrice' : 'takeProfitPrice'] = o.trigger_price;
        }
        if (o.take_profit || o.stop_loss) {
          if (!can.attached_tp_sl) {
            throw ContractError.of(
              'NOT_SUPPORTED',
              req.market === 'margin'
                ? `${req.exchange} does not support attached take profit or stop loss on margin. The order was not sent.`
                : `${req.exchange} does not attach a take profit or a stop loss to an order; conditional.create keeps them on the server`,
            );
          }
          if (o.take_profit) params.takeProfit = { triggerPrice: o.take_profit.trigger_price };
          if (o.stop_loss) params.stopLoss = { triggerPrice: o.stop_loss.trigger_price };
        }
      }
      // HTX keeps the long and the short of a coin-margined contract apart: each order says whether it opens or closes one.
      if (venueOf(req.exchange) === 'htx' && contractKind(o.symbol) === 'inverse') params.offset = o.reduce_only ? 'close' : 'open';
      if (o.leverage !== undefined) Object.assign(params, orderLeverageParams(req.exchange, o.leverage));
      if (o.margin_mode) params.marginMode = o.margin_mode;
      if (o.loan !== undefined) params.marginLoan = o.loan;
      const raw = await trading.createOrder(o.symbol, o.type, o.side, o.amount, o.type === 'limit' ? o.price : undefined, params);
      const order = toOrder(raw as Record<string, unknown>, { exchange: req.exchange, market: req.market ?? 'spot' }, now());
      if (!order) throw ContractError.of('UPSTREAM_UNAVAILABLE', 'The exchange took the order but did not describe it. Check the open orders.', { retryable: false, outcome: 'unknown' });
      return order;
    },
    async findOrder(req) {
      if (!carriesClientOrderId(req.exchange)) throw ContractError.of('NOT_SUPPORTED', `${req.exchange} does not keep a client order id`);
      const { trading } = await tradingOf(req);
      const scope = { exchange: req.exchange, market: req.market ?? ('spot' as const) };
      const sent = exchangeOrderId(scope.exchange, scope.market, req.client_order_id);
      const params = req.margin_mode ? { marginMode: req.margin_mode } : undefined;
      const pick = (raw: unknown[]) =>
        raw.map((o) => toOrder(o as Record<string, unknown>, scope, now())).find((o) => o !== null && sameClientOrderId(sent, o.client_order_id)) ?? null;
      return (
        pick(await (params ? trading.fetchOpenOrders(req.symbol, params) : trading.fetchOpenOrders(req.symbol))) ??
        pick(
          await (params
            ? trading.fetchOrders(req.symbol, msFromUs(req.since_us), RECENT_ORDERS, params)
            : trading.fetchOrders(req.symbol, msFromUs(req.since_us), RECENT_ORDERS)),
        )
      );
    },
    async cancelOrder(req) {
      const { trading } = await tradingOf(req);
      const params = req.margin_mode ? { marginMode: req.margin_mode } : undefined;
      const raw = await (params ? trading.cancelOrder(req.order_id, req.symbol, params) : trading.cancelOrder(req.order_id, req.symbol));
      return raw && typeof raw === 'object' ? toOrder(raw as Record<string, unknown>, { exchange: req.exchange, market: req.market ?? 'spot' }, now()) : null;
    },
    async leverageMarkets(req) {
      const { trading } = await tradingOf(req);
      const markets = (await trading.leverageMarkets(req.market_type)).map(toLeverageMarket).sort((a, b) => a.symbol.localeCompare(b.symbol));
      return { account_id: req.accountId, exchange: req.exchange, markets };
    },
    async leverages(req) {
      const { trading } = await tradingOf(req);
      const leverages = (await trading.fetchLeverages(req.symbols, { refresh: req.refresh === true })).map(toLeverageSetting);
      return { account_id: req.accountId, exchange: req.exchange, leverages };
    },
    async setLeverage(req) {
      const { trading } = await tradingOf(req);
      // "max" takes each pair's published cap.
      const caps = req.leverage === 'max' ? new Map((await trading.leverageMarkets()).filter((m) => m.maxLeverage).map((m) => [m.symbol, Math.floor(m.maxLeverage!)])) : null;
      // Each provider sets its own pause between writes: an exchange needs one, the in-memory demo none.
      const pause = trading.leverageWriteDelayMs ?? LEVERAGE_WRITE_DELAY_MS;
      const results = [];
      for (const [i, symbol] of req.symbols.entries()) {
        const target = req.leverage === 'max' ? caps?.get(symbol) : req.leverage;
        if (!target || target < 1) {
          results.push({ symbol, leverage: 0, success: false, unchanged: false, message: 'No max leverage published for this pair' });
          continue;
        }
        const r = await trading.setLeverage(target, symbol);
        results.push({ symbol, leverage: target, success: r.success, unchanged: r.unchanged === true, message: r.message });
        if (pause > 0 && i < req.symbols.length - 1) await new Promise((done) => setTimeout(done, pause));
      }
      return { account_id: req.accountId, results };
    },
    async transferWallets(req) {
      const inst = await factory.create({ ...req.config, exchangeId: req.exchange, marketType: req.market ?? req.config.marketType });
      const accounts = inst.transferAccounts ? await inst.transferAccounts() : { supported: false, accounts: [] };
      return {
        account_id: req.accountId,
        exchange: req.exchange,
        supported: accounts.supported,
        wallets: accounts.accounts.map((a) => ({ id: a.id, label: a.label, ...(a.needsSymbol ? { needs_symbol: true } : {}) })),
      };
    },
    async transferBalances(req) {
      const { trading } = await tradingOf(req);
      if (!trading.fetchTransferBalances) throw ContractError.of('NOT_SUPPORTED', `provider ${factory.id} does not move funds between wallets`);
      const free = await trading.fetchTransferBalances(req.wallet, req.symbol);
      const balances = Object.entries(free)
        .filter(([, v]) => Number.isFinite(v) && v > 0)
        .map(([currency, v]) => ({ currency, free: v }))
        .sort((a, b) => a.currency.localeCompare(b.currency));
      return { account_id: req.accountId, wallet: req.wallet, ...(req.symbol ? { symbol: req.symbol } : {}), balances };
    },
    async transfer(req) {
      const { inst, trading } = await tradingOf(req);
      if (!inst.transferAccounts || !trading.transfer) throw ContractError.of('NOT_SUPPORTED', `provider ${factory.id} does not move funds between wallets`);
      const request = {
        code: req.currency.trim().toUpperCase(),
        amount: req.amount,
        fromAccount: req.from,
        toAccount: req.to,
        ...(req.symbol ? { symbol: req.symbol } : {}),
      };
      const accounts = await inst.transferAccounts();
      const problem = validateTransfer(request, accounts);
      if (problem) {
        if (
          problem === 'Unknown account: isolated' &&
          accounts.supported &&
          canonicalExchangeId(req.exchange.trim().toLowerCase()) === 'bitget'
        ) {
          throw ContractError.of('NOT_SUPPORTED', 'Bitget unified accounts do not support isolated margin.');
        }
        throw ContractError.of('BAD_REQUEST', problem);
      }
      const r = await trading.transfer(request);
      return {
        account_id: req.accountId,
        transfer: {
          id: r.id ?? null,
          status: r.status ?? null,
          currency: r.code,
          amount: r.amount,
          from: r.fromAccount,
          to: r.toAccount,
          ...(r.symbol ? { symbol: r.symbol } : {}),
          ts_us: r.timestampUs === undefined ? null : (r.timestampUs as TsUs),
        },
      };
    },
  };

  return {
    id: factory.id,
    displayName: factory.displayName,
    kind: options.kind,
    priority: factory.priority,
    moduleId: options.moduleId,
    ...(options.removed ? { removed: options.removed } : {}),
    capabilities: () => caps,

    async exchanges() {
      return factory.supportedExchanges === '*' ? [...options.allExchanges()].sort() : [...factory.supportedExchanges].sort();
    },

    knows: (exchange) => (factory.supportedExchanges === '*' ? options.allExchanges().includes(canonicalExchangeId(exchange)) : factory.supportedExchanges.includes(exchange)),

    async symbols(exchange, market) {
      const inst = await instance(exchange, market);
      if (inst.listMarkets) {
        const markets = (await inst.listMarkets()) as Record<string, unknown>[];
        return markets
          .filter((m) => m && typeof m.symbol === 'string' && m.active !== false && inMarket(m, market))
          .map((m) => m.symbol as string)
          .sort();
      }
      return [...((await inst.getCapabilities()).symbols ?? [])].sort();
    },

    async marketInfo(req) {
      const inst = await instance(req.exchange, req.market);
      const raw = (await inst.getMarket(req.symbol)) as Record<string, unknown> | null;
      if (!raw) return null;
      const baseMargin = raw.margin === false ? { margin_modes: [], margin_loans: [] } : marginOrderCapabilities(req.exchange, req.market);
      const margin =
        raw.isolated === false
          ? { ...baseMargin, margin_modes: baseMargin.margin_modes.filter((m) => m !== 'isolated') }
          : baseMargin;
      return {
        ...toMarketInfo(raw, req, await inst.precisionMode?.()),
        ...(await nativeOrdersOf(inst, req.symbol)),
        order_leverage: orderCarriesLeverage(req.exchange, req.symbol),
        ...margin,
      };
    },

    async ticker(req) {
      const inst = await instance(req.exchange, req.market);
      return toTicker((await inst.fetchTicker(req.symbol)) as Record<string, unknown>, req, now());
    },

    async orderBook(req) {
      const inst = await instance(req.exchange, req.market);
      return toOrderBook((await inst.fetchOrderBook(req.symbol, req.limit)) as Record<string, unknown>, req, now(), req.limit);
    },

    async trades(req) {
      const inst = await instance(req.exchange, req.market);
      const since = req.since_us === undefined ? undefined : msFromUs(req.since_us);
      return toTrades(await inst.fetchTrades(req.symbol, since, req.limit), req);
    },

    async candles(req) {
      const inst = await instance(req.exchange, req.market);
      const since = req.since_us === undefined ? undefined : msFromUs(req.since_us);
      return toCandles(await inst.fetchOHLCV(req.symbol, req.timeframe, since, req.limit), req, req.timeframe);
    },

    async futuresStats(req) {
      const inst = await instance(req.exchange, req.market);
      if (!inst.fetchFuturesStats) throw ContractError.of('NOT_SUPPORTED', `provider ${factory.id} has no futures stats`);
      const raw = await inst.fetchFuturesStats(req.symbol);
      return raw ? toFuturesStats(raw, req) : null;
    },

    stream(req, signal) {
      return watchLoop(factory, req, signal, now, options.removed);
    },

    ...(caps.trading ? { account } : {}),
  };
}

async function* watchLoop(
  factory: ServerProviderFactory,
  req: StreamRequest,
  signal: AbortSignal,
  now: () => TsUs,
  removed?: AbortSignal,
): AsyncGenerator<StreamUpdate> {
  const dataType = WATCH_TYPE[req.type];
  const active = removed ? AbortSignal.any([signal, removed]) : signal;
  const inst = await factory.create({ exchangeId: req.exchange, marketType: req.market, ccxtType: 'pro' });
  try {
    if (active.aborted) return;
    if (!inst.supportsWatch(dataType)) throw ContractError.of('NOT_SUPPORTED', `provider ${factory.id} cannot stream ${req.type}`);
    if (req.type === 'candles' && !req.timeframe) throw ContractError.of('BAD_REQUEST', 'candles need a timeframe');
    while (!active.aborted) {
      let raw: unknown;
      try {
        raw = await untilAborted(inst.watch(dataType, req.symbol, req.timeframe), active);
      } catch (error) {
        if (active.aborted) return;
        throw error;
      }
      if (active.aborted) return;
      switch (req.type) {
        case 'ticker':
          yield { type: 'ticker', data: toTicker(raw as Record<string, unknown>, req, now()) };
          break;
        case 'orderbook':
          yield { type: 'orderbook', data: toOrderBook(raw as Record<string, unknown>, req, now(), STREAM_BOOK_DEPTH) };
          break;
        case 'trades':
          yield { type: 'trades', data: toTrades(raw, req) };
          break;
        case 'candles':
          yield { type: 'candles', data: toCandles(raw, req, req.timeframe!) };
          break;
      }
    }
  } finally {
    await Promise.resolve(inst.dispose?.()).catch((error) => console.warn(`[stream] dispose ${factory.id} failed:`, error));
  }
}
