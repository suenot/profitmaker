import { AsyncLocalStorage } from 'node:async_hooks';
import ccxt from 'ccxt';
import type { ProviderRequestConfig } from '@profitmaker/types';
import { contractKind } from '../market/leverage';
import * as ccxtCache from '../services/ccxtCache';
import type { CCXTInstanceConfig } from '../services/ccxtCache';
import { canonicalExchangeId } from '../services/exchangeIds';
import { isMarginMarket } from './marginOrders';

/**
 * WebSocket order routing for the ccxt provider (#444).
 *
 * Placing and canceling orders over an already-open ccxt.pro WebSocket skips a
 * fresh REST round trip. The socket is warmed when somebody reads the orders or
 * positions of the account, never at order time. When the exchange lacks a
 * matching WS method, the socket is not open yet, or the order carries
 * parameters the WS method drops or rejects, the call goes over REST before
 * anything is sent. Once a WS order is dispatched, a lost answer is never
 * retried over REST: placeOnce looks it up by client_order_id instead.
 */

type Params = Record<string, unknown>;
type MarketKind = 'spot' | 'linear' | 'inverse';

export interface WsCreateOrderRequest {
  symbol: string;
  type: string;
  side: string;
  amount: number;
  price: number | undefined;
  params: Params;
}

interface WsClientLike {
  connection?: { readyState?: unknown };
  subscriptions?: Record<string, unknown>;
  futures?: Record<string, unknown>;
  error?: unknown;
  isOpen?: () => boolean;
  connect?: () => Promise<unknown>;
  send?: (message: unknown) => Promise<unknown>;
}

interface CcxtLike {
  id?: unknown;
  timeout?: unknown;
  has?: Record<string, unknown>;
  urls?: Record<string, unknown>;
  options?: Record<string, unknown>;
  markets?: Record<string, Record<string, unknown>>;
  clients?: Record<string, WsClientLike | undefined>;
  isSandboxModeEnabled?: boolean;
  client?: (url: string) => WsClientLike;
  authenticate?: (...args: unknown[]) => Promise<unknown>;
  implodeHostname?: (url: string) => string;
  getUrl?: (channel: string, access?: string) => string;
  getWsUrl?: (isPrivate?: boolean) => string;
  getUrlByMarket?: (market: Record<string, unknown>) => string;
  getTypeByMarket?: (market: Record<string, unknown>) => string;
  isGateStock?: (market: Record<string, unknown>) => boolean;
  amountToPrecision?: (symbol: string, amount: number) => string | number;
  priceToPrecision?: (symbol: string, price: number) => string | number;
  watch?: (...args: unknown[]) => Promise<unknown>;
  watchMultiple?: (...args: unknown[]) => Promise<unknown>;
  sendWsMessage?: (...args: unknown[]) => Promise<unknown>;
  createOrder?: (
    symbol: string,
    type: string,
    side: string,
    amount: number,
    price?: number,
    params?: Params,
  ) => Promise<unknown>;
  createOrderWs?: (
    symbol: string,
    type: string,
    side: string,
    amount: number,
    price?: number,
    params?: Params,
  ) => Promise<unknown>;
  cancelOrder?: (id: string, symbol?: string, params?: Params) => Promise<unknown>;
  cancelOrderWs?: (id: string, symbol?: string, params?: Params) => Promise<unknown>;
}

interface OrderSocketTarget {
  url: string;
  requiresAuth: boolean;
  connect: () => Promise<void>;
}

/**
 * Exchanges whose ccxt.pro WS order methods cannot safely replace REST:
 * - binanceus: ccxt inherits ws-api.binance.com instead of binance.us;
 * - cex: createOrderWs targets legacy ws.cex.io without sub-account accountId (#454) or market orders.
 */
const EXCLUDED_EXCHANGES: ReadonlySet<string> = new Set(['binanceus', 'cex']);

/** Regional and derivatives ccxt ids that inherit another exchange's WS order implementation. */
const WS_FAMILY: Record<string, string> = {
  binanceusdm: 'binance',
  binancecoinm: 'binance',
  bybiteu: 'bybit',
  bybitid: 'bybit',
  myokx: 'okx',
  okxus: 'okx',
  gateeu: 'gate',
  bequant: 'hitbtc',
};

/** Exchange families whose ccxt.pro WS order methods, parameter support, and socket URLs are audited. */
const SUPPORTED_WS_FAMILIES: ReadonlySet<string> = new Set([
  'binance',
  'bybit',
  'okx',
  'gate',
  'bitvavo',
  'bit2me',
  'coinbaseinternational',
  'cryptocom',
  'hitbtc',
  'hyperliquid',
  'kraken',
  'lighter',
  'nado',
  'pacifica',
  'poloniex',
]);

const TRIGGER_KEYS = [
  'triggerPrice',
  'stopPrice',
  'stop_price',
  'trigger_price',
  'triggerPx',
  'stopLossPrice',
  'slTriggerPx',
  'takeProfitPrice',
  'tpTriggerPx',
  'trigger',
] as const;

const TRAILING_KEYS = [
  'trailingAmount',
  'trailingPercent',
  'trailingStop',
  'trailingDelta',
  'trailingLimitAmount',
  'trailingLimitPercent',
  'trailingPrice',
  'callbackRate',
  'callbackRatio',
  'callbackSpread',
] as const;

const EXIT_KEYS = ['takeProfit', 'stopLoss'] as const;
const CANCEL_TRIGGER_KEYS = ['trigger', 'stop', 'conditional', 'is_stop_order', 'trailing'] as const;
const BINANCE_EXTRA_CCXT_KEYS = ['cost', 'hedged', 'icebergAmount', 'quoteOrderQty'] as const;
const OKX_ALGO_TYPES: ReadonlySet<string> = new Set(['trigger', 'conditional', 'oco', 'move_order_stop', 'iceberg', 'twap']);

/** Default reply deadline for WS order/cancel calls when `ex.timeout` is unset or non-positive. */
const DEFAULT_WS_REQUEST_TIMEOUT_MS = 30_000;
/** Deadline for opening and authenticating an order WebSocket during background warm-up. */
const WARM_CONNECT_TIMEOUT_MS = 15_000;
/** Cooldown after a failed WS warm-up so periodic order polls do not hammer an unreachable socket. */
const WARM_FAILURE_COOLDOWN_MS = 30_000;

/** Open underlying socket object for each WebSocket client whose warm-up (connect + auth) completed cleanly. */
const readyConnections = new WeakMap<object, unknown>();
/** In-flight warm-ups deduplicated per (pro instance, url). */
const warmingUrls = new WeakMap<object, Map<string, Promise<void>>>();
/** Next allowed retry timestamp after a failed warm-up, per (pro instance, url). */
const retryAfter = new WeakMap<object, Map<string, number>>();

class WsSocketClosedBeforeSendError extends Error {
  constructor() {
    super('Order WebSocket closed before dispatch');
    this.name = 'WsSocketClosedBeforeSendError';
  }
}

interface WsDispatchGuard {
  pro: CcxtLike;
  target: OrderSocketTarget;
  client: WsClientLike;
  connection: unknown;
  /** The message was written to the socket, or this can't be ruled out: never resend it over REST. */
  sent: boolean;
  /** The call has ended without a write, so a message still waiting in ccxt's queue must not go out. */
  abandoned: boolean;
  /** Socket that ccxt has queued the message for. */
  queuedUrl?: string;
  /** Ends the call when the write is refused. */
  refuse: (error: WsSocketClosedBeforeSendError) => void;
}

const WS_CLOSED_BEFORE_SEND = Symbol('wsClosedBeforeSend');
const wsDispatchGuard = new AsyncLocalStorage<WsDispatchGuard>();
/** Set while ccxt sends a login message, which is not the order itself. */
const wsAuthRefresh = new AsyncLocalStorage<true>();
const guardedProInstances = new WeakSet<object>();
/** Calls waiting for their write, per client whose `send` is wrapped. */
const waitingWrites = new WeakMap<object, Set<WsDispatchGuard>>();

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

const hasAny = (params: Params, keys: readonly string[]): boolean =>
  keys.some((key) => params[key] !== undefined && params[key] !== false);

const exchangeIdOf = (ex: CcxtLike): string =>
  typeof ex.id === 'string' ? canonicalExchangeId(ex.id.trim().toLowerCase()) : '';

const familyOf = (ex: CcxtLike): string => {
  const id = exchangeIdOf(ex);
  return WS_FAMILY[id] ?? id;
};

const positiveTimeoutMs = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

const wsRequestTimeoutMs = (pro: CcxtLike, rest: CcxtLike): number =>
  positiveTimeoutMs(pro.timeout) ?? positiveTimeoutMs(rest.timeout) ?? DEFAULT_WS_REQUEST_TIMEOUT_MS;

function withDeadline<T>(work: Promise<T>, ms: number, makeError: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(makeError()), ms);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
  });
  return Promise.race([work, deadline]).finally(() => {
    clearTimeout(timer);
  });
}

function transmittedAmount(ex: CcxtLike, symbol: string, amount: number): number {
  if (typeof ex.amountToPrecision !== 'function') return amount;
  try {
    const formatted = ex.amountToPrecision(symbol, amount);
    const parsed = Number(formatted);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : amount;
  } catch {
    return amount;
  }
}

function transmittedPrice(
  ex: CcxtLike,
  symbol: string,
  price: number | undefined,
): number | undefined {
  if (price === undefined) return undefined;
  if (typeof ex.priceToPrecision !== 'function') return price;
  try {
    const formatted = ex.priceToPrecision(symbol, price);
    const parsed = Number(formatted);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : price;
  } catch {
    return price;
  }
}

type CcxtCtor = (new (...args: unknown[]) => unknown) & { prototype?: Record<string, unknown> };

const ccxtModule = ccxt as unknown as {
  exchanges?: string[];
  pro?: Record<string, CcxtCtor | undefined>;
  Exchange?: CcxtCtor;
};

const knownExchanges = new Set<string>(ccxtModule.exchanges ?? []);
const proOrderWsSupportCache = new Map<string, boolean>();

/** Whether a real ccxt.pro class overrides createOrderWs or cancelOrderWs (without constructing it). */
function proClassHasOrderWs(exchangeId: string): boolean {
  const id = canonicalExchangeId(exchangeId.trim().toLowerCase());
  if (EXCLUDED_EXCHANGES.has(id)) return false;
  const cached = proOrderWsSupportCache.get(id);
  if (cached !== undefined) return cached;
  const cls = ccxtModule.pro?.[id];
  const baseCreate = ccxtModule.Exchange?.prototype?.createOrderWs;
  const baseCancel = ccxtModule.Exchange?.prototype?.cancelOrderWs;
  const supported =
    typeof cls === 'function' &&
    (cls.prototype?.createOrderWs !== baseCreate || cls.prototype?.cancelOrderWs !== baseCancel);
  proOrderWsSupportCache.set(id, supported);
  return supported;
}

function marketOf(ex: CcxtLike, symbol?: string): Record<string, unknown> | undefined {
  if (!symbol) return undefined;
  return asRecord(ex.markets?.[symbol]);
}

function resolveMarketKind(ex: CcxtLike, symbol?: string, marketType?: string): MarketKind | null {
  const rawType = asString(marketType) ?? asString(ex.options?.defaultType);
  if (rawType === 'margin' || rawType === 'option') return null;
  const market = marketOf(ex, symbol);
  if (market) {
    if (market.option === true || market.stock === true) return null;
    if (market.spot === true) return 'spot';
    if (market.linear === true) return 'linear';
    if (market.inverse === true) return 'inverse';
    if (market.margin === true) return null;
  }
  const id = exchangeIdOf(ex);
  if (symbol) {
    if (/-[CP]$/.test(symbol)) return null;
    return contractKind(symbol) ?? 'spot';
  }
  if (id === 'binancecoinm') return 'inverse';
  if (id === 'binanceusdm') return 'linear';
  if (rawType === 'futures' || rawType === 'future' || rawType === 'swap') {
    return ex.options?.defaultSubType === 'inverse' ? 'inverse' : 'linear';
  }
  if (rawType === 'delivery') return 'inverse';
  return 'spot';
}

function isSpotOnlyMarket(ex: CcxtLike, symbol?: string, marketType?: string): boolean {
  const market = marketOf(ex, symbol);
  if (market) return market.spot === true;
  return resolveMarketKind(ex, symbol, marketType) === 'spot';
}

/** Resolve the exact WebSocket URL and connection/auth procedure that createOrderWs/cancelOrderWs use. */
function orderSocketTarget(ex: CcxtLike, symbol?: string, marketType?: string): OrderSocketTarget | null {
  if (isMarginMarket(marketType, ex as { options?: { defaultType?: unknown } })) return null;
  const id = exchangeIdOf(ex);
  if (EXCLUDED_EXCHANGES.has(id)) return null;
  const family = familyOf(ex);
  if (!SUPPORTED_WS_FAMILIES.has(family)) return null;
  const api = asRecord(ex.urls?.api);
  const ws = asRecord(api?.ws);

  const connectOnly = (url: string | undefined): OrderSocketTarget | null => {
    if (!url) return null;
    return {
      url,
      requiresAuth: false,
      connect: async () => {
        if (typeof ex.client === 'function') await ex.client(url).connect?.();
      },
    };
  };

  const authDefault = (url: string | undefined): OrderSocketTarget | null => {
    if (!url) return null;
    return {
      url,
      requiresAuth: true,
      connect: async () => {
        if (typeof ex.authenticate === 'function') await ex.authenticate();
      },
    };
  };

  switch (family) {
    case 'binance': {
      const kind = resolveMarketKind(ex, symbol, marketType);
      if (!kind) return null;
      const wsApi = asRecord(ws?.['ws-api']);
      return connectOnly(asString(wsApi?.[kind]));
    }
    case 'bybit': {
      const rawUrl = asString(asRecord(ws?.private)?.trade);
      if (!rawUrl) return null;
      const url = typeof ex.implodeHostname === 'function' ? ex.implodeHostname(rawUrl) : rawUrl;
      return {
        url,
        requiresAuth: true,
        connect: async () => {
          if (typeof ex.authenticate === 'function') await ex.authenticate(url);
        },
      };
    }
    case 'okx': {
      const url =
        typeof ex.getUrl === 'function'
          ? asString(ex.getUrl('private', 'private'))
          : asString(api?.ws)
            ? `${asString(api?.ws)}/private`
            : undefined;
      return authDefault(url);
    }
    case 'gate': {
      const market = marketOf(ex, symbol);
      if (market) {
        if (typeof ex.isGateStock === 'function' && ex.isGateStock(market)) return null;
        const messageType =
          typeof ex.getTypeByMarket === 'function'
            ? asString(ex.getTypeByMarket(market))
            : market.spot === true
              ? 'spot'
              : 'futures';
        if (!messageType || messageType === 'options') return null;
        const url = typeof ex.getUrlByMarket === 'function' ? asString(ex.getUrlByMarket(market)) : undefined;
        if (!url) return null;
        return {
          url,
          requiresAuth: true,
          connect: async () => {
            if (typeof ex.authenticate === 'function') await ex.authenticate(url, messageType);
          },
        };
      }
      const kind = resolveMarketKind(ex, symbol, marketType);
      if (!kind) return null;
      const messageType = kind === 'spot' ? 'spot' : 'futures';
      let url: string | undefined;
      if (kind === 'spot') {
        url = asString(api?.spot);
      } else {
        const settle = kind === 'inverse' ? 'btc' : 'usdt';
        const rawType = asString(marketType) ?? asString(ex.options?.defaultType);
        const section = rawType === 'delivery' ? asRecord(api?.future) : asRecord(api?.swap);
        url = asString(section?.[settle]);
      }
      if (!url) return null;
      return {
        url,
        requiresAuth: true,
        connect: async () => {
          if (typeof ex.authenticate === 'function') await ex.authenticate(url, messageType);
        },
      };
    }
    case 'bitvavo':
    case 'bit2me':
      return authDefault(asString(api?.ws));
    case 'coinbaseinternational': {
      const url = typeof ex.getWsUrl === 'function' ? asString(ex.getWsUrl(true)) : asString(api?.wsPrivate);
      return authDefault(url);
    }
    case 'cryptocom':
    case 'hitbtc':
    case 'poloniex':
      return authDefault(asString(ws?.private));
    case 'hyperliquid':
      return connectOnly(asString(ws?.public));
    case 'kraken': {
      const url = asString(ws?.privateV2);
      if (!url) return null;
      return {
        url,
        requiresAuth: true,
        connect: async () => {
          if (typeof ex.authenticate === 'function') await ex.authenticate();
          if (typeof ex.client === 'function') await ex.client(url).connect?.();
        },
      };
    }
    case 'lighter':
      return connectOnly(asString(api?.ws));
    case 'nado':
      return connectOnly(asString(ws?.gateway));
    case 'pacifica': {
      const bucket = ex.isSandboxModeEnabled ? asRecord(ex.urls?.test) : api;
      return connectOnly(asString(asRecord(bucket?.ws)?.public));
    }
    default:
      return null;
  }
}

function isClientOpen(client: WsClientLike | undefined): boolean {
  if (!client || client.error !== undefined) return false;
  if (client.connection && typeof client.connection.readyState === 'number') {
    return client.connection.readyState === 1;
  }
  if (typeof client.isOpen === 'function') {
    try {
      return client.isOpen() === true;
    } catch {
      return false;
    }
  }
  return false;
}

function isClientReady(ex: CcxtLike, target: OrderSocketTarget): boolean {
  const client = ex.clients?.[target.url];
  if (!isClientOpen(client) || !client) {
    if (client) readyConnections.delete(client);
    return false;
  }
  if (!target.requiresAuth) return true;
  const connection = client.connection ?? client;
  if (readyConnections.has(client)) {
    return readyConnections.get(client) === connection;
  }
  // Kraken caches its REST auth token on urls.api.ws.private rather than privateV2.
  if (familyOf(ex) === 'kraken') {
    const authUrl = asString(asRecord(asRecord(ex.urls?.api)?.ws)?.private);
    const authClient = authUrl ? ex.clients?.[authUrl] : undefined;
    return Boolean(authClient?.subscriptions?.authenticated) && !('authenticateFlight' in (authClient?.futures ?? {}));
  }
  return Boolean(client.subscriptions?.authenticated) && !('authenticated' in (client.futures ?? {}));
}

/** Pure read-only check: true only when the exchange's order WebSocket is open and ready to send. */
export function isOrderSocketOpen(ex: unknown, symbol?: string, marketType?: string): boolean {
  const pro = asRecord(ex) as CcxtLike | undefined;
  if (!pro) return false;
  const target = orderSocketTarget(pro, symbol, marketType);
  if (!target) return false;
  return isClientReady(pro, target);
}

/**
 * Whether `createOrderWs` accepts the exact parameters of this order on this
 * exchange. Returns a fresh params object when safe for WS, or `{ ok: false }`
 * when the order must go over REST.
 */
export function canCreateOrderWs(
  ex: unknown,
  order: Pick<WsCreateOrderRequest, 'symbol' | 'type' | 'side' | 'price' | 'params'>,
  marketType?: string,
): { ok: true; params: Params } | { ok: false } {
  const pro = asRecord(ex) as CcxtLike | undefined;
  if (!pro || pro.has?.createOrderWs !== true || typeof pro.createOrderWs !== 'function') {
    return { ok: false };
  }
  const id = exchangeIdOf(pro);
  if (EXCLUDED_EXCHANGES.has(id)) return { ok: false };
  if (
    isMarginMarket(marketType, pro as { options?: { defaultType?: unknown } }) ||
    order.params.marginMode !== undefined
  ) {
    return { ok: false };
  }

  const params = { ...order.params };
  const family = familyOf(pro);

  switch (family) {
    case 'binance': {
      const kind = resolveMarketKind(pro, order.symbol, marketType);
      if (!kind) return { ok: false };
      // binance.createOrderWs re-merges un-omitted params after createOrderRequest,
      // leaking raw ccxt keys (postOnly, stopLossPrice, triggerPrice, clientOrderId)
      // that Binance WS-API rejects. Translate clientOrderId to native newClientOrderId
      // and send orders carrying other ccxt-only keys over REST.
      if (
        hasAny(params, TRIGGER_KEYS) ||
        hasAny(params, TRAILING_KEYS) ||
        hasAny(params, EXIT_KEYS) ||
        hasAny(params, BINANCE_EXTRA_CCXT_KEYS) ||
        Boolean(params.postOnly) ||
        (kind === 'spot' && Boolean(params.reduceOnly))
      ) {
        return { ok: false };
      }
      if (params.clientOrderId !== undefined) {
        if (params.newClientOrderId === undefined) params.newClientOrderId = params.clientOrderId;
        delete params.clientOrderId;
      }
      return { ok: true, params };
    }
    case 'bybit': {
      const isOco = params.stopLossPrice !== undefined && params.takeProfitPrice !== undefined;
      if (isOco || hasAny(params, TRAILING_KEYS) || Boolean(params.tradingStopEndpoint)) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'okx': {
      if (
        hasAny(params, TRIGGER_KEYS) ||
        hasAny(params, TRAILING_KEYS) ||
        OKX_ALGO_TYPES.has(order.type.toLowerCase())
      ) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'gate': {
      const market = marketOf(pro, order.symbol);
      if (market && ((typeof pro.isGateStock === 'function' && pro.isGateStock(market)) || market.option === true)) {
        return { ok: false };
      }
      // gate.createOrderWs always sends order_place and never routes triggers to price_orders.
      if (hasAny(params, TRIGGER_KEYS) || hasAny(params, TRAILING_KEYS) || hasAny(params, EXIT_KEYS)) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'bitvavo': {
      if (hasAny(params, EXIT_KEYS) || hasAny(params, TRAILING_KEYS) || Boolean(params.reduceOnly)) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'bit2me': {
      const isOco = params.stopLossPrice !== undefined && params.takeProfitPrice !== undefined;
      if (isOco || hasAny(params, EXIT_KEYS) || hasAny(params, TRAILING_KEYS) || Boolean(params.reduceOnly)) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'coinbaseinternational': {
      if (
        params.stopLossPrice !== undefined ||
        params.takeProfitPrice !== undefined ||
        hasAny(params, EXIT_KEYS) ||
        hasAny(params, TRAILING_KEYS)
      ) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'cryptocom': {
      if (hasAny(params, EXIT_KEYS) || hasAny(params, TRAILING_KEYS)) return { ok: false };
      return { ok: true, params };
    }
    case 'hitbtc': {
      if (
        params.stopLossPrice !== undefined ||
        params.takeProfitPrice !== undefined ||
        hasAny(params, EXIT_KEYS) ||
        hasAny(params, TRAILING_KEYS)
      ) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'hyperliquid': {
      if (hasAny(params, TRAILING_KEYS)) return { ok: false };
      return { ok: true, params };
    }
    case 'kraken': {
      if (
        params.triggerPrice !== undefined ||
        params.stopPrice !== undefined ||
        hasAny(params, EXIT_KEYS) ||
        hasAny(params, TRAILING_KEYS) ||
        params.cost !== undefined ||
        params.oflags !== undefined ||
        params.close !== undefined
      ) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'lighter': {
      if (hasAny(params, TRAILING_KEYS)) return { ok: false };
      return { ok: true, params };
    }
    case 'nado':
    case 'pacifica': {
      if (hasAny(params, TRIGGER_KEYS) || hasAny(params, EXIT_KEYS) || hasAny(params, TRAILING_KEYS)) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    case 'poloniex': {
      // poloniex.createOrderWs only handles plain spot orders and discards LIMIT_MAKER for postOnly.
      if (
        !isSpotOnlyMarket(pro, order.symbol, marketType) ||
        Boolean(params.postOnly) ||
        Boolean(params.reduceOnly) ||
        hasAny(params, TRIGGER_KEYS) ||
        hasAny(params, EXIT_KEYS) ||
        hasAny(params, TRAILING_KEYS)
      ) {
        return { ok: false };
      }
      return { ok: true, params };
    }
    default:
      return { ok: false };
  }
}

/**
 * Whether `cancelOrderWs` accepts this cancellation on this exchange.
 * Returns the normalized symbol & params for WS, or `{ ok: false }` for REST.
 */
export function canCancelOrderWs(
  ex: unknown,
  symbol: string | undefined,
  params: Params = {},
  marketType?: string,
): { ok: true; symbol: string | undefined; params: Params } | { ok: false } {
  const pro = asRecord(ex) as CcxtLike | undefined;
  if (!pro || pro.has?.cancelOrderWs !== true || typeof pro.cancelOrderWs !== 'function') {
    return { ok: false };
  }
  const id = exchangeIdOf(pro);
  if (EXCLUDED_EXCHANGES.has(id)) return { ok: false };
  if (
    isMarginMarket(marketType, pro as { options?: { defaultType?: unknown } }) ||
    params.marginMode !== undefined
  ) {
    return { ok: false };
  }

  const cloned = { ...params };
  const family = familyOf(pro);
  const hasTriggerCancel = hasAny(cloned, CANCEL_TRIGGER_KEYS);

  switch (family) {
    case 'binance': {
      if (!symbol) return { ok: false };
      const kind = resolveMarketKind(pro, symbol, marketType);
      if (!kind) return { ok: false };
      if (hasTriggerCancel && kind !== 'linear') return { ok: false };
      return { ok: true, symbol, params: cloned };
    }
    case 'bybit': {
      // bybit.cancelOrderWs strips orderFilter, which spot trigger/tpsl cancels require.
      if (!symbol || hasTriggerCancel || cloned.orderFilter !== undefined) return { ok: false };
      return { ok: true, symbol, params: cloned };
    }
    case 'okx': {
      if (!symbol || hasTriggerCancel) return { ok: false };
      return { ok: true, symbol, params: cloned };
    }
    case 'gate': {
      const market = marketOf(pro, symbol);
      if (
        !symbol ||
        hasTriggerCancel ||
        (market && ((typeof pro.isGateStock === 'function' && pro.isGateStock(market)) || market.option === true))
      ) {
        return { ok: false };
      }
      return { ok: true, symbol, params: cloned };
    }
    case 'bitvavo':
    case 'lighter':
      return symbol ? { ok: true, symbol, params: cloned } : { ok: false };
    case 'bit2me':
    case 'coinbaseinternational':
    case 'cryptocom':
    case 'hitbtc':
      return hasTriggerCancel ? { ok: false } : { ok: true, symbol, params: cloned };
    case 'hyperliquid':
      return symbol && !hasTriggerCancel && !cloned.twap ? { ok: true, symbol, params: cloned } : { ok: false };
    case 'kraken': {
      // kraken.cancelOrderWs rejects any non-undefined symbol and does not map clientOrderId/userref.
      if (Object.keys(cloned).length > 0) return { ok: false };
      return { ok: true, symbol: undefined, params: {} };
    }
    case 'nado':
    case 'pacifica':
      return symbol && !hasTriggerCancel ? { ok: true, symbol, params: cloned } : { ok: false };
    case 'poloniex':
      return isSpotOnlyMarket(pro, symbol, marketType) && !hasTriggerCancel
        ? { ok: true, symbol, params: cloned }
        : { ok: false };
    default:
      return { ok: false };
  }
}

function readPeekFn(): ((config: CCXTInstanceConfig) => unknown) | undefined {
  try {
    const fn = (ccxtCache as Record<string, unknown>).peekCCXTInstance;
    return typeof fn === 'function' ? (fn as (config: CCXTInstanceConfig) => unknown) : undefined;
  } catch {
    return undefined;
  }
}

function shouldAttemptWarm(config: ProviderRequestConfig, ex: CcxtLike): boolean {
  if (isMarginMarket(config.marketType, ex as { options?: { defaultType?: unknown } })) return false;
  const rawId = exchangeIdOf(ex) || asString(config.exchangeId)?.trim().toLowerCase() || '';
  if (!rawId) return false;
  const canonical = canonicalExchangeId(rawId);
  if (EXCLUDED_EXCHANGES.has(canonical)) return false;
  const family = WS_FAMILY[canonical] ?? canonical;
  if (!SUPPORTED_WS_FAMILIES.has(family)) return false;
  if (ex.has?.createOrderWs === true || ex.has?.cancelOrderWs === true) return true;
  return knownExchanges.has(canonical) ? proClassHasOrderWs(canonical) : false;
}

/**
 * Open (and authenticate, if needed) the account's pro order WebSocket in the
 * background when somebody reads orders or positions. Never blocks or throws.
 */
export function warmWsOrders(config: ProviderRequestConfig, ex: unknown, symbol?: string): void {
  const current = asRecord(ex) as CcxtLike | undefined;
  if (!current || !shouldAttemptWarm(config, current)) return;

  void (async () => {
    const proRaw =
      config.ccxtType === 'pro'
        ? current
        : await ccxtCache.getCCXTInstance({ ...config, ccxtType: 'pro' });
    const pro = asRecord(proRaw) as CcxtLike | undefined;
    if (!pro || (pro.has?.createOrderWs !== true && pro.has?.cancelOrderWs !== true)) return;

    const target = orderSocketTarget(pro, symbol, config.marketType);
    if (!target || isClientReady(pro, target)) return;

    const until = retryAfter.get(pro)?.get(target.url);
    if (until !== undefined && Date.now() < until) return;

    let pending = warmingUrls.get(pro);
    if (!pending) {
      pending = new Map();
      warmingUrls.set(pro, pending);
    }
    if (pending.has(target.url)) return;

    const task = withDeadline(target.connect(), WARM_CONNECT_TIMEOUT_MS, () => new Error('WS warm-up timed out'))
      .then(() => {
        const client = pro.clients?.[target.url];
        if (client && isClientOpen(client)) {
          readyConnections.set(client, client.connection ?? client);
          retryAfter.get(pro)?.delete(target.url);
        }
      })
      .catch(() => {
        let map = retryAfter.get(pro);
        if (!map) {
          map = new Map();
          retryAfter.set(pro, map);
        }
        map.set(target.url, Date.now() + WARM_FAILURE_COOLDOWN_MS);
      })
      .finally(() => {
        pending?.delete(target.url);
      });

    pending.set(target.url, task);
    await task;
  })().catch(() => undefined);
}

function peekProInstance(config: ProviderRequestConfig, restEx: CcxtLike): CcxtLike | undefined {
  if (config.ccxtType === 'pro') return restEx;
  const peek = readPeekFn();
  if (!peek) return undefined;
  return asRecord(peek({ ...config, ccxtType: 'pro' })) as CcxtLike | undefined;
}

function isDispatchSocketAlive(ex: CcxtLike, guard: WsDispatchGuard, url: string): boolean {
  const current = ex.clients?.[url];
  if (!current || !isClientOpen(current)) return false;
  if (url !== guard.target.url) return true;
  return current === guard.client && (current.connection ?? current) === guard.connection;
}

function checkDispatchSocket(
  ex: CcxtLike,
  guard: WsDispatchGuard,
  url: unknown,
  isAuthRefresh = false,
): void {
  if (url === guard.target.url) {
    const current = ex.clients?.[guard.target.url];
    const socketAlive = isDispatchSocketAlive(ex, guard, guard.target.url);
    if (!socketAlive || (!isAuthRefresh && guard.target.requiresAuth && !isClientReady(ex, guard.target))) {
      if (current && !socketAlive) readyConnections.delete(current);
      throw new WsSocketClosedBeforeSendError();
    }
    return;
  }
  const otherClient = typeof url === 'string' ? ex.clients?.[url] : undefined;
  if (!isClientOpen(otherClient)) {
    throw new WsSocketClosedBeforeSendError();
  }
}

/**
 * ccxt connects, throttles and writes only after `watch` has returned, so the
 * socket can still close in between. Wrap the client's `send` to check the
 * socket right before the write, and to mark the order as sent only then.
 */
function queueWrite(ex: CcxtLike, guard: WsDispatchGuard, url: unknown): void {
  const client = typeof url === 'string' ? ex.clients?.[url] : undefined;
  if (!client || typeof client.send !== 'function') {
    guard.sent = true;
    return;
  }
  guard.queuedUrl = url as string;

  const known = waitingWrites.get(client);
  if (known) {
    known.add(guard);
    return;
  }
  const waiting = new Set([guard]);
  waitingWrites.set(client, waiting);
  const origSend = client.send;
  client.send = function guardedSend(this: WsClientLike, message: unknown): Promise<unknown> {
    const current = wsDispatchGuard.getStore();
    if (!current) {
      // Not known whose message this is: it may be any of the waiting ones.
      for (const other of waiting) other.sent = true;
      waiting.clear();
    } else if (waiting.has(current) && !wsAuthRefresh.getStore()) {
      if (current.abandoned) return Promise.resolve(null);
      try {
        checkDispatchSocket(current.pro, current, current.queuedUrl);
      } catch (err) {
        current.refuse(err as WsSocketClosedBeforeSendError);
        // Not a failed send: rejecting it would make ccxt drop the socket, which may be healthy.
        return Promise.resolve(null);
      }
      current.sent = true;
      waiting.delete(current);
    }
    return origSend.call(this, message);
  };
}

function installWsDispatchGuard(pro: CcxtLike): void {
  if (guardedProInstances.has(pro)) return;
  guardedProInstances.add(pro);

  if (typeof pro.client === 'function') {
    const origClient = pro.client;
    pro.client = function guardedClient(this: CcxtLike, url: string): WsClientLike {
      const guard = wsDispatchGuard.getStore();
      if (guard && guard.pro === this && !guard.sent && url === guard.target.url) {
        checkDispatchSocket(this, guard, url, true);
      }
      return origClient.call(this, url);
    };
  }

  if (typeof pro.watch === 'function') {
    const origWatch = pro.watch;
    pro.watch = function guardedWatch(this: CcxtLike, ...args: unknown[]): Promise<unknown> {
      const guard = wsDispatchGuard.getStore();
      if (guard && guard.pro === this && !guard.sent) {
        const [url, messageHash] = args;
        const isAuthRefresh = messageHash === 'authenticated';
        checkDispatchSocket(this, guard, url, isAuthRefresh);
        if (isAuthRefresh) return wsAuthRefresh.run(true, () => origWatch.apply(this, args));
        queueWrite(this, guard, url);
      }
      return origWatch.apply(this, args);
    };
  }

  if (typeof pro.watchMultiple === 'function') {
    const origWatchMultiple = pro.watchMultiple;
    pro.watchMultiple = function guardedWatchMultiple(this: CcxtLike, ...args: unknown[]): Promise<unknown> {
      const guard = wsDispatchGuard.getStore();
      if (guard && guard.pro === this && !guard.sent) {
        const [url] = args;
        checkDispatchSocket(this, guard, url);
        queueWrite(this, guard, url);
      }
      return origWatchMultiple.apply(this, args);
    };
  }

  if (typeof pro.sendWsMessage === 'function') {
    const origSendWsMessage = pro.sendWsMessage;
    pro.sendWsMessage = function guardedSendWsMessage(this: CcxtLike, ...args: unknown[]): Promise<unknown> {
      const guard = wsDispatchGuard.getStore();
      if (guard && guard.pro === this && !guard.sent) {
        const [url] = args;
        checkDispatchSocket(this, guard, url);
        queueWrite(this, guard, url);
      }
      return origSendWsMessage.apply(this, args);
    };
  }
}

async function runGuardedWsDispatch<T>(
  pro: CcxtLike,
  target: OrderSocketTarget,
  fn: () => Promise<T>,
  timeoutMs: number,
  makeTimeoutError: () => Error,
): Promise<T | typeof WS_CLOSED_BEFORE_SEND> {
  const client = pro.clients?.[target.url];
  if (!client || !isClientReady(pro, target)) return WS_CLOSED_BEFORE_SEND;
  installWsDispatchGuard(pro);
  let refuse!: WsDispatchGuard['refuse'];
  const refused = new Promise<never>((_, reject) => {
    refuse = reject;
  });
  const guard: WsDispatchGuard = {
    pro,
    target,
    client,
    connection: client.connection ?? client,
    sent: false,
    abandoned: false,
    refuse,
  };
  let timedOut = false;
  try {
    return await withDeadline(Promise.race([wsDispatchGuard.run(guard, fn), refused]), timeoutMs, () => {
      timedOut = true;
      return makeTimeoutError();
    });
  } catch (err) {
    if (guard.sent || timedOut) throw err;
    if (err instanceof WsSocketClosedBeforeSendError) return WS_CLOSED_BEFORE_SEND;
    // ccxt fails the call as soon as the socket closes, before it gets to the write.
    if (guard.queuedUrl !== undefined && !isDispatchSocketAlive(pro, guard, guard.queuedUrl)) {
      return WS_CLOSED_BEFORE_SEND;
    }
    throw err;
  } finally {
    if (!guard.sent) guard.abandoned = true;
  }
}

/**
 * Some ccxt.pro WS order responses (Bybit, OKX, Hyperliquid, Kraken) return a
 * parsed order without `symbol`, `side`, `type`, `amount`, or `price`. Fill
 * only what the caller already sent (using the exchange-rounded amount and
 * price when available), never an `id`.
 */
function fillCreateOrderDefaults(
  raw: unknown,
  order: WsCreateOrderRequest,
  normalizedAmount: number = order.amount,
  normalizedPrice: number | undefined = order.price,
): unknown {
  const rec = asRecord(raw);
  if (!rec || rec.id === undefined || rec.id === null) return raw;
  const clientOrderId =
    asString(order.params.clientOrderId) ??
    asString(order.params.newClientOrderId) ??
    asString(order.params.client_oid) ??
    asString(order.params.client_order_id);
  return {
    ...rec,
    symbol: rec.symbol ?? order.symbol,
    side: rec.side ?? order.side,
    type: rec.type ?? order.type,
    amount: rec.amount ?? normalizedAmount,
    price: rec.price ?? normalizedPrice,
    clientOrderId: rec.clientOrderId ?? clientOrderId,
  };
}

function fillCancelOrderDefaults(raw: unknown, symbol?: string): unknown {
  const rec = asRecord(raw);
  if (!rec || rec.id === undefined || rec.id === null || !symbol || rec.symbol !== undefined) return raw;
  return { ...rec, symbol };
}

/**
 * Send one order over an already-open pro WebSocket when supported, otherwise
 * over REST. Never falls back to REST after dispatch starts: a lost or
 * timed-out answer propagates so `placeOnce` looks the order up by
 * clientOrderId where supported.
 */
export async function createOrderMaybeWs(
  config: ProviderRequestConfig,
  restEx: unknown,
  order: WsCreateOrderRequest,
): Promise<unknown> {
  const rest = asRecord(restEx) as CcxtLike;
  const pro = peekProInstance(config, rest);
  const target = pro ? orderSocketTarget(pro, order.symbol, config.marketType) : null;
  if (pro && target && isClientReady(pro, target)) {
    const check = canCreateOrderWs(pro, order, config.marketType);
    if (check.ok) {
      const timeoutMs = wsRequestTimeoutMs(pro, rest);
      const raw = await runGuardedWsDispatch(
        pro,
        target,
        () =>
          pro.createOrderWs!(
            order.symbol,
            order.type,
            order.side,
            order.amount,
            order.price,
            check.params,
          ),
        timeoutMs,
        () => new ccxt.RequestTimeout(`${exchangeIdOf(pro) || 'ccxt'} createOrderWs timed out after ${timeoutMs} ms`),
      );
      if (raw !== WS_CLOSED_BEFORE_SEND) {
        return fillCreateOrderDefaults(
          raw,
          order,
          transmittedAmount(pro, order.symbol, order.amount),
          transmittedPrice(pro, order.symbol, order.price),
        );
      }
    }
  }
  return rest.createOrder!(order.symbol, order.type, order.side, order.amount, order.price, order.params);
}

/**
 * Cancel one order over an already-open pro WebSocket when supported,
 * otherwise over REST. Never falls back to REST after dispatch starts.
 */
export async function cancelOrderMaybeWs(
  config: ProviderRequestConfig,
  restEx: unknown,
  id: string,
  symbol?: string,
  params?: Params,
): Promise<unknown> {
  const rest = asRecord(restEx) as CcxtLike;
  const pro = peekProInstance(config, rest);
  const target = pro ? orderSocketTarget(pro, symbol, config.marketType) : null;
  if (pro && target && isClientReady(pro, target)) {
    const check = canCancelOrderWs(pro, symbol, params ?? {}, config.marketType);
    if (check.ok) {
      const timeoutMs = wsRequestTimeoutMs(pro, rest);
      const hasParams = Object.keys(check.params).length > 0;
      const raw = await runGuardedWsDispatch(
        pro,
        target,
        () =>
          hasParams ? pro.cancelOrderWs!(id, check.symbol, check.params) : pro.cancelOrderWs!(id, check.symbol),
        timeoutMs,
        () => new ccxt.RequestTimeout(`${exchangeIdOf(pro) || 'ccxt'} cancelOrderWs timed out after ${timeoutMs} ms`),
      );
      if (raw !== WS_CLOSED_BEFORE_SEND) {
        return fillCancelOrderDefaults(raw, symbol);
      }
    }
  }
  return params ? rest.cancelOrder!(id, symbol, params) : rest.cancelOrder!(id, symbol);
}
