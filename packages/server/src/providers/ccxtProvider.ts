import type {
  ServerProviderFactory,
  ServerProviderInstance,
  ServerProviderTrading,
  ServerWatchDataType,
  ProviderRequestConfig,
  ExchangeCapabilities,
  LeverageMarket,
  LeverageMarketType,
  LeverageSetting,
} from '@profitmaker/types';
import { ContractError } from '../market/errors';
import { getCCXTInstance, releaseCCXTInstance } from '../services/ccxtCache';
import { bookDepth } from './bookDepth';
import { cancelAnyOrder, nativeOrderParams, nativeOrdersOf, readOpenOrders } from './ccxtTriggers';
import { cancelOrderMaybeWs, createOrderMaybeWs, warmWsOrders } from './ccxtWsOrders';
import { readFuturesStats } from './futuresStats';
import { isIsolatedMarginExchange, readIsolatedBalances } from './isolatedMargin';
import {
  isMarginMarket,
  marginOrderParams,
  prepareMarginCancel,
  prepareMarginList,
  prepareMarginTrades,
  runMarginPlace,
  type MarginOrderAction,
} from './marginOrders';
import { withReferencePrice } from './referencePrice';
import { listTransferAccounts, readTransferBalances, resolveBalanceParams, runTransfer } from './transfers';

/**
 * Highest leverage a market allows, read from the metadata ccxt already loaded.
 * Exchanges disagree on where they put it, so try the unified limit first, then
 * the common raw fields, then Binance's `requiredMarginPercent` (0.8% ⇒ 125x).
 */
function maxLeverageOf(market: any): number | undefined {
  const limit = Number(market?.limits?.leverage?.max);
  if (Number.isFinite(limit) && limit > 1) return limit;

  const info = market?.info || {};
  for (const field of ['maxLeverage', 'max_leverage', 'leverageMax']) {
    const value = Number(info[field]);
    if (Number.isFinite(value) && value > 1) return value;
  }

  const marginPercent = Number(info.requiredMarginPercent);
  if (Number.isFinite(marginPercent) && marginPercent > 0) {
    const derived = 100 / marginPercent;
    if (derived > 1) return derived;
  }

  return undefined;
}

/**
 * Exchanges without a batch leverage call (bybit is the common one: it has
 * `fetchLeverage` but no `fetchLeverages`) need one request per symbol. Running
 * those strictly one after another makes a 50-pair chunk a 50×RTT wait, so they
 * go out with a small window open. The cap stays low on purpose — reading a
 * position is one of the tighter per-endpoint rate limits on every exchange.
 */
const LEVERAGE_READ_CONCURRENCY = 5;

/**
 * Read-through cache for leverage settings.
 *
 * Keyed on the ccxt instance, which the instance cache already scopes to one
 * account on one exchange, so entries cannot leak between accounts and die with
 * the instance they belong to. Without this, reopening the widget re-reads every
 * pair the account has — 700+ private calls for data that changes only when
 * somebody sets a leverage, which is exactly what invalidates it below.
 */
const LEVERAGE_CACHE_TTL_MS = 5 * 60_000;
const leverageCache = new WeakMap<object, Map<string, { row: LeverageSetting; at: number }>>();

function cacheFor(ex: object): Map<string, { row: LeverageSetting; at: number }> {
  let cache = leverageCache.get(ex);
  if (!cache) {
    cache = new Map();
    leverageCache.set(ex, cache);
  }
  return cache;
}

function cachedLeverage(ex: object, symbol: string, now: number): LeverageSetting | undefined {
  const hit = cacheFor(ex).get(symbol);
  return hit && now - hit.at < LEVERAGE_CACHE_TTL_MS ? hit.row : undefined;
}

function rememberLeverages(ex: object, rows: LeverageSetting[], now: number): void {
  const cache = cacheFor(ex);
  for (const row of rows) {
    if (row.symbol) cache.set(row.symbol, { row, at: now });
  }
}

/** Run `fn` over `items` with at most `limit` in flight, preserving input order. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R | undefined>,
): Promise<R[]> {
  const slots = Array.from<R | undefined>({ length: items.length });
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      slots[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return slots.filter((row): row is R => row !== undefined);
}

/** Normalize a ccxt Leverage into our flat setting row. */
function toSetting(lev: any, source: LeverageSetting['source']): LeverageSetting {
  const long = Number(lev?.longLeverage);
  const short = Number(lev?.shortLeverage);
  const effective = Number.isFinite(long) && long > 0 ? long : Number.isFinite(short) && short > 0 ? short : undefined;
  return {
    symbol: lev?.symbol,
    leverage: effective,
    longLeverage: Number.isFinite(long) ? long : undefined,
    shortLeverage: Number.isFinite(short) ? short : undefined,
    marginMode: lev?.marginMode ?? undefined,
    source,
  };
}

const WATCH_METHOD: Record<ServerWatchDataType, string> = {
  ticker: 'watchTicker',
  trades: 'watchTrades',
  orderbook: 'watchOrderBook',
  ohlcv: 'watchOHLCV',
  balance: 'watchBalance',
};

const UNWATCH_METHOD: Partial<Record<ServerWatchDataType, string>> = {
  ticker: 'unWatchTicker',
  trades: 'unWatchTrades',
  orderbook: 'unWatchOrderBook',
  ohlcv: 'unWatchOHLCV',
};

interface WatchChannel {
  dataType: ServerWatchDataType;
  symbol: string;
  timeframe?: string;
}

const channelKey = ({ dataType, symbol, timeframe }: WatchChannel): string =>
  JSON.stringify([dataType, symbol, timeframe ?? null]);

/**
 * Consumers per exchange-side channel, per ccxt instance. The public instance
 * is shared by every socket, so one socket leaving must not stop a channel
 * another socket still reads: the channel is unwatched when its last consumer
 * is disposed (#70).
 */
const channelConsumers = new WeakMap<object, Map<string, number>>();

/** How long an exchange may take to confirm that a channel is stopped. */
const UNWATCH_PATIENCE_MS = 3_000;

/**
 * Stop one exchange-side channel. Exchanges whose ccxt class has no unWatch*
 * for this type keep the channel until the instance closes; that is ccxt's
 * limit, not ours.
 *
 * ccxt waits for the exchange to confirm, for ever when the connection is
 * gone. A stream that failed reports its error only after this, so the wait
 * has an end.
 */
async function unwatchChannel(ex: any, { dataType, symbol, timeframe }: WatchChannel): Promise<void> {
  const method = UNWATCH_METHOD[dataType];
  if (!method || !ex.has?.[method] || typeof ex[method] !== 'function') return;
  const stopped = (async () => (dataType === 'ohlcv' ? ex.unWatchOHLCV(symbol, timeframe) : ex[method](symbol)))().catch((error: unknown) =>
    console.warn(`Failed to ${method} ${symbol} on ${ex.id}:`, error),
  );
  let patience: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([stopped, new Promise<void>((resolve) => (patience = setTimeout(resolve, UNWATCH_PATIENCE_MS)))]);
  clearTimeout(patience);
}

/**
 * Built-in 'ccxt' provider: a thin wrapper over ccxtCache. Other providers
 * (a module's native bindings, for example) register beside it through the
 * same factory contract.
 */
function makeCcxtInstance(config: ProviderRequestConfig): ServerProviderInstance {
  // The cached ccxt instance, made by the first call that needs it. A stream
  // never does: made here, a refusal would reach nobody.
  let instanceP: Promise<any> | undefined;
  const instance = (): Promise<any> => (instanceP ??= getCCXTInstance(config));

  // Streaming state. Only watch() leases: REST callers never dispose, so a
  // lease taken at create() would pin every instance forever.
  let streamP: Promise<any> | undefined;
  const watched = new Map<string, WatchChannel>();
  let disposed = false;

  const streamInstance = (): Promise<any> => {
    if (!streamP) {
      const p = getCCXTInstance(config, { lease: true });
      streamP = p;
      // A failed creation holds no lease; let the next watch() retry it.
      p.catch(() => { if (streamP === p) streamP = undefined; });
    }
    return streamP;
  };

  const resolveMargin = (
    action: MarginOrderAction,
    params?: Record<string, unknown>,
    ex?: { id?: unknown; name?: unknown; options?: { defaultType?: unknown } },
  ): Record<string, unknown> | undefined => {
    if (!isMarginMarket(config.marketType, ex)) return params;
    return marginOrderParams(action, ex, config.exchangeId, params);
  };

  const trading: ServerProviderTrading = {
    async createOrder(symbol, type, side, amount, price, params) {
      resolveMargin('place', params);
      const ex = await instance();
      const dispatch = async (orderAmount: number, orderPrice: number | undefined, orderParams: Record<string, unknown> | undefined) => {
        const native = await nativeOrderParams(ex, { symbol, type, side, params: orderParams ?? {} });
        const sent = await withReferencePrice(ex, { symbol, type, price: orderPrice, params: native });
        if (ex.id === 'cex' && !ex.options?.createOrder?.accountId && !sent.params.accountId) {
          throw ContractError.of(
            'BAD_REQUEST',
            'CEX.IO needs the name of a sub-account to place an order. Set it on the exchange account. The order was not sent.',
          );
        }
        return createOrderMaybeWs(config, ex, {
          symbol,
          type,
          side,
          amount: orderAmount,
          price: sent.price,
          params: sent.params,
        });
      };
      if (isMarginMarket(config.marketType, ex)) {
        return runMarginPlace(ex, config, { symbol, type, side, amount, price, params }, (prepared) =>
          dispatch(prepared.amount, prepared.price, prepared.params),
        );
      }
      return dispatch(amount, price, params);
    },
    async cancelOrder(orderId, symbol, params) {
      resolveMargin('cancel', params);
      const ex = await instance();
      const checked = isMarginMarket(config.marketType, ex)
        ? await prepareMarginCancel(ex, config.exchangeId, params)
        : params;
      return cancelAnyOrder(ex, orderId, symbol, checked, (id, sym, extra) =>
        cancelOrderMaybeWs(config, ex, id, sym, extra),
      );
    },
    async fetchMyTrades(symbol, since, limit, params) {
      resolveMargin('trades', params);
      const ex = await instance();
      const checked = isMarginMarket(config.marketType, ex)
        ? await prepareMarginTrades(ex, config.exchangeId, symbol, params)
        : params;
      if (!ex.has?.fetchMyTrades) return [];
      return checked ? ex.fetchMyTrades(symbol, since, limit, checked) : ex.fetchMyTrades(symbol, since, limit);
    },
    async fetchOrders(symbol, since, limit, params) {
      resolveMargin('list', params);
      const ex = await instance();
      warmWsOrders(config, ex, symbol);
      let openParams = params;
      let historyParams = params;
      if (isMarginMarket(config.marketType, ex)) {
        ({ openParams, historyParams } = await prepareMarginList(ex, config.exchangeId, symbol, params, { includeHistory: true }));
      }
      if (ex.has?.fetchOrders) return openParams ? ex.fetchOrders(symbol, since, limit, openParams) : ex.fetchOrders(symbol, since, limit);
      // Bybit, OKX, Kraken and others have no single list of all orders: the open and the past ones are read apart.
      const past = ex.has?.fetchCanceledAndClosedOrders ? ['fetchCanceledAndClosedOrders'] : ['fetchClosedOrders', 'fetchCanceledOrders'];
      const lists = await Promise.all([
        ex.has?.fetchOpenOrders ? readOpenOrders(ex, symbol, since, limit, openParams) : [],
        ...past
          .filter((method) => ex.has?.[method])
          .map((method) => (historyParams ? ex[method](symbol, since, limit, historyParams) : ex[method](symbol, since, limit))),
      ]);
      const byId = new Map(lists.flat().map((order: any) => [order.id, order]));
      const orders = [...byId.values()].sort((a: any, b: any) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
      return limit ? orders.slice(-limit) : orders;
    },
    async fetchOpenOrders(symbol, params) {
      resolveMargin('list', params);
      const ex = await instance();
      warmWsOrders(config, ex, symbol);
      const checked = isMarginMarket(config.marketType, ex)
        ? (await prepareMarginList(ex, config.exchangeId, symbol, params)).openParams
        : params;
      if (!ex.has?.fetchOpenOrders) return [];
      return readOpenOrders(ex, symbol, undefined, undefined, checked);
    },
    async fetchPositions(symbols) {
      const ex = await instance();
      warmWsOrders(config, ex, symbols?.[0]);
      if (!ex.has?.fetchPositions) return [];
      return ex.fetchPositions(symbols);
    },
    async fetchLedger(code, since, limit, params) {
      const ex = await instance();
      if (!ex.has?.fetchLedger) return [];
      return ex.fetchLedger(code, since, limit, params ?? {});
    },

    async leverageMarkets(marketType) {
      const ex = await instance();
      const out: LeverageMarket[] = [];
      for (const market of Object.values(ex.markets || {}) as any[]) {
        if (!market) continue;
        const type: LeverageMarketType | null = market.swap ? 'swap' : market.future ? 'future' : null;
        if (!type) continue;
        if (marketType && type !== marketType) continue;
        if (market.active === false) continue;
        out.push({ symbol: market.symbol, marketType: type, maxLeverage: maxLeverageOf(market), minLeverage: 1 });
      }
      return out.sort((a, b) => a.symbol.localeCompare(b.symbol));
    },

    async fetchLeverages(symbols, options) {
      const ex = await instance();
      const now = Date.now();

      // 0) Serve what is still fresh, and only ask the exchange for the rest.
      //    A reload from the widget passes refresh and skips this entirely.
      let pending = symbols;
      if (symbols?.length && !options?.refresh) {
        const cached: LeverageSetting[] = [];
        const missing: string[] = [];
        for (const symbol of symbols) {
          const hit = cachedLeverage(ex, symbol, now);
          if (hit) cached.push(hit);
          else missing.push(symbol);
        }
        if (!missing.length) return cached;
        if (cached.length) {
          const fetched = await this.fetchLeverages(missing, options);
          // Cached rows first would reorder the result; keep the caller's order.
          const bySymbol = new Map([...cached, ...fetched].map(row => [row.symbol, row]));
          return symbols.map(s => bySymbol.get(s)).filter((row): row is LeverageSetting => !!row);
        }
        pending = missing;
      }

      // 1) Unified batch — one call for every symbol the exchange reports.
      if (ex.has?.fetchLeverages) {
        try {
          const all = await ex.fetchLeverages(pending);
          const rows = Object.values(all || {}).map((lev: any) => toSetting(lev, 'fetchLeverages'));
          if (rows.length) {
            rememberLeverages(ex, rows, now);
            return rows;
          }
        } catch {
          // Fall through — some exchanges advertise it but reject the call shape.
        }
      }

      // 2) Per-symbol, only for what was explicitly asked for (this is the path
      //    the widget's lazy loading drives, in modest chunks).
      if (ex.has?.fetchLeverage && pending?.length) {
        const rows = await mapWithConcurrency(pending, LEVERAGE_READ_CONCURRENCY, async (symbol) => {
          try {
            return toSetting(await ex.fetchLeverage(symbol), 'fetchLeverage');
          } catch (err) {
            // A symbol the account can't query is simply absent from the result,
            // but log it: a rate-limited batch fails this way too, and a silent
            // gap is indistinguishable from "this pair has no leverage".
            console.warn(`[leverage] ${ex.id} fetchLeverage(${symbol}) failed:`, err instanceof Error ? err.message : err);
            return undefined;
          }
        });
        if (rows.length) {
          rememberLeverages(ex, rows, now);
          return rows;
        }
      }

      // 3) Positions carry the leverage in use — covers exchanges with neither
      //    unified call, but only for pairs that have a position/risk row.
      if (ex.has?.fetchPositions) {
        try {
          const positions = await ex.fetchPositions(pending);
          const rows: LeverageSetting[] = (positions || [])
            .filter((p: any) => p?.symbol && p?.leverage)
            .map((p: any) => ({
              symbol: p.symbol,
              leverage: Number(p.leverage),
              marginMode: p.marginMode,
              source: 'position' as const,
            }));
          rememberLeverages(ex, rows, now);
          return rows;
        } catch (err) {
          console.warn(`[leverage] ${ex.id} fetchPositions fallback failed:`, err instanceof Error ? err.message : err);
          return [];
        }
      }

      return [];
    },

    async setLeverage(leverage, symbol, params) {
      const ex = await instance();
      if (!ex.has?.setLeverage) {
        return { symbol, leverage, success: false, message: `${ex.id} does not support setLeverage` };
      }
      // Whatever the outcome, the cached value for this pair is no longer
      // something to answer reads with — even a rejected write can land after a
      // timeout on some exchanges.
      cacheFor(ex).delete(symbol);
      try {
        await ex.setLeverage(leverage, symbol, params || {});
        return { symbol, leverage, success: true, message: `Set to ${leverage}x` };
      } catch (err) {
        // Classification mirrors the standalone bulk scripts: "not modified" is a
        // success (the value is already what we want), an open position is a hard
        // refusal worth surfacing verbatim to the user.
        const message = err instanceof Error ? err.message : String(err);
        const lower = message.toLowerCase();
        if (lower.includes('not modified') || lower.includes('already')) {
          return { symbol, leverage, success: true, unchanged: true, message: `Already at ${leverage}x` };
        }
        if (lower.includes('position') && (lower.includes('exist') || lower.includes('open'))) {
          return { symbol, leverage, success: false, message: 'Position exists, cannot change leverage' };
        }
        return { symbol, leverage, success: false, message: message.slice(0, 160) };
      }
    },
    async fetchTransferBalances(account, symbol) {
      if (account === 'isolated' && !isIsolatedMarginExchange(config.exchangeId)) {
        throw ContractError.of('NOT_SUPPORTED', `${config.exchangeId} does not support isolated margin balances.`);
      }
      return readTransferBalances(await instance(), account, symbol);
    },
    async transfer(request) {
      return runTransfer(await instance(), request);
    },
  };

  return {
    async fetchTicker(symbol) {
      return (await instance()).fetchTicker(symbol);
    },
    async fetchOrderBook(symbol, limit) {
      const ex = await instance();
      return ex.fetchOrderBook(symbol, bookDepth(ex.id, symbol, limit));
    },
    async fetchTrades(symbol, since, limit) {
      return (await instance()).fetchTrades(symbol, since, limit);
    },
    async fetchOHLCV(symbol, timeframe, since, limit) {
      return (await instance()).fetchOHLCV(symbol, timeframe, since, limit);
    },
    async fetchBalance(params) {
      const ex = await instance();
      return ex.fetchBalance(await resolveBalanceParams(ex, params));
    },
    async fetchIsolatedBalances(symbol) {
      if (!isIsolatedMarginExchange(config.exchangeId)) {
        throw ContractError.of('NOT_SUPPORTED', `${config.exchangeId} does not support isolated margin balances.`);
      }
      return readIsolatedBalances(await instance(), config.exchangeId, symbol);
    },
    async getCapabilities(): Promise<ExchangeCapabilities> {
      const ex = await instance();
      return {
        has: ex.has ?? {},
        markets: Object.keys(ex.markets || {}),
        symbols: ex.symbols || [],
        timeframes: ex.timeframes
          ? (Array.isArray(ex.timeframes) ? ex.timeframes : Object.keys(ex.timeframes))
          : [],
        fees: ex.fees || {},
      };
    },
    async getMarket(symbol) {
      const ex = await instance();
      return ex.markets?.[symbol] ?? null;
    },
    async listMarkets() {
      const ex = await instance();
      await ex.loadMarkets();
      return Object.values(ex.markets ?? {});
    },
    async precisionMode() {
      const ex = await instance();
      // ccxt constants: DECIMAL_PLACES 2, SIGNIFICANT_DIGITS 3, TICK_SIZE 4.
      if (ex.precisionMode === 4) return 'tick';
      if (ex.precisionMode === 2) return 'decimals';
      return 'significant';
    },
    async fetchFuturesStats(symbol) {
      return readFuturesStats(await instance(), symbol);
    },
    async transferAccounts() {
      return listTransferAccounts(await instance());
    },
    async nativeOrders(symbol) {
      if (isMarginMarket(config.marketType)) return { trigger_orders: false, attached_tp_sl: false };
      return nativeOrdersOf(await instance(), symbol);
    },
    async watch(dataType, symbol, timeframe) {
      if (disposed) throw new Error('Provider instance disposed');
      // The leased instance: cache eviction and expiry skip it while a stream
      // reads from it.
      const ex = await streamInstance();
      // dispose() may have run during the await; watching now would open a
      // channel nothing releases.
      if (disposed) throw new Error('Provider instance disposed');
      const method = WATCH_METHOD[dataType];
      if (!ex.has?.[method]) throw new Error(`${ex.id} does not support ${method}`);
      if (dataType === 'ohlcv' && !timeframe) throw new Error('Timeframe is required for OHLCV subscription');

      const channel: WatchChannel = { dataType, symbol, timeframe: dataType === 'ohlcv' ? timeframe : undefined };
      const key = channelKey(channel);
      if (!watched.has(key)) {
        watched.set(key, channel);
        let counts = channelConsumers.get(ex);
        if (!counts) channelConsumers.set(ex, (counts = new Map()));
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }

      if (dataType === 'ohlcv') return ex.watchOHLCV(symbol, timeframe);
      if (dataType === 'balance') return ex.watchBalance();
      return ex[method](symbol);
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      if (!streamP) return; // never streamed: no lease, no channels
      const ex = await streamP.catch(() => null);
      if (!ex) return;

      const counts = channelConsumers.get(ex);
      const idle: WatchChannel[] = [];
      for (const [key, channel] of watched) {
        const left = (counts?.get(key) ?? 1) - 1;
        if (left > 0) counts!.set(key, left);
        else {
          counts?.delete(key);
          idle.push(channel);
        }
      }
      watched.clear();

      // Drop the lease but keep the shared instance cached (see releaseCCXTInstance).
      await releaseCCXTInstance(config, ex, { close: false });
      await Promise.all(idle.map((channel) => unwatchChannel(ex, channel)));
    },
    supportsWatch(dataType) {
      // Capability is per-instance; resolved when the instance is awaited. We
      // can't synchronously know `has` before loadMarkets, so report true and
      // let watch() throw a precise error if unsupported (matches prior behavior).
      return dataType in WATCH_METHOD;
    },
    trading,
  };
}

export const ccxtProviderFactory: ServerProviderFactory = {
  id: 'ccxt',
  displayName: 'CCXT (built-in)',
  supportedExchanges: '*',
  priority: 100, // low priority so a specialized provider can take precedence
  capabilities: { markets: ['spot', 'margin', 'futures'], trading: true },
  create: makeCcxtInstance,
};