import { createHash } from 'node:crypto';
import ccxt from 'ccxt';
import type { ProviderRequestConfig } from '@profitmaker/types';
import type { ErrorCode, MarginLoan, MarginMode, Market } from '@profitmaker/types/contract';
import { ContractError, sentOnceError, toContractError } from '../market/errors';
import { canonicalExchangeId } from '../services/exchangeIds';
import { bitgetUnified, kucoinUnified } from './ccxtTriggers';
import { centralAccountOf } from './centralAccount';

/**
 * Margin orders on ccxt (#468, #494, #496, #497).
 *
 * The server hands `market: 'margin'` to ccxt as `options.defaultType = 'margin'`,
 * which ccxt ignores when placing, listing or canceling orders unless
 * `marginMode` (`cross` or `isolated`) and venue-specific borrowing parameters
 * are given.
 *
 * Cross margin orders, order listings, cancels and own trades are allowed for
 * exchanges listed in `RULES` below, and isolated margin operations are allowed
 * on Binance, Bitget (classic) and KuCoin (classic), always sending an explicit
 * loan choice (including for `none`). Exchanges whose account settings govern
 * margin mode or borrowing (Bybit, OKX, Gate) read those settings before placing
 * an order, refuse mismatches without mutating any setting, and check free
 * balance on `loan: "none"` whenever the account would borrow automatically.
 * Everything else — other exchanges, `isolated` on Bybit/OKX/Gate or unified
 * accounts without isolated spot margin, missing `marginMode`, trigger orders,
 * attached exits, `reduceOnly`, and server-held conditional orders — is refused
 * with NOT_SUPPORTED before anything leaves the server.
 */

export type MarginOrderAction = 'place' | 'list' | 'cancel' | 'trades';

interface MarginExchangeLike {
  id?: unknown;
  name?: unknown;
  options?: { defaultType?: unknown };
}

export interface MarginPlaceOrder {
  symbol: string;
  type: string;
  side: string;
  amount: number;
  price?: number;
  params?: Record<string, unknown>;
}

export interface PreparedMarginOrder {
  amount: number;
  price?: number;
  params: Record<string, unknown>;
}

interface MarginRule {
  modes: readonly MarginMode[];
  loans: readonly MarginLoan[];
  /** Venue-specific order parameters for placing an order; always explicit, including `none`. */
  placeParams: (mode: MarginMode, loan: MarginLoan, rest: Record<string, unknown>) => Record<string, unknown>;
  /** Venue-specific params when listing open margin orders. */
  openListParams?: (mode: MarginMode, rest: Record<string, unknown>) => Record<string, unknown>;
  /** Venue-specific params when listing historical margin orders (defaults to openListParams). */
  historyListParams?: (mode: MarginMode, rest: Record<string, unknown>) => Record<string, unknown>;
  /** Venue-specific params when canceling a margin order. */
  cancelParams?: (mode: MarginMode, rest: Record<string, unknown>) => Record<string, unknown>;
  /** Venue-specific params when reading own margin trades. */
  tradesParams?: (mode: MarginMode, rest: Record<string, unknown>) => Record<string, unknown>;
}

const MODES: readonly MarginMode[] = ['cross', 'isolated'];
const LOANS: readonly MarginLoan[] = ['none', 'borrow', 'repay'];
const NO_REPAY_LOANS: readonly MarginLoan[] = ['none', 'borrow'];

const omitKey = (obj: Record<string, unknown>, key: string): Record<string, unknown> => {
  const { [key]: _dropped, ...clean } = obj;
  return clean;
};

const RULES: Record<string, MarginRule> = {
  binance: {
    modes: MODES,
    loans: LOANS,
    placeParams: (mode, loan, rest) => ({
      ...rest,
      marginMode: mode,
      sideEffectType: loan === 'borrow' ? 'MARGIN_BUY' : loan === 'repay' ? 'AUTO_REPAY' : 'NO_SIDE_EFFECT',
    }),
  },
  bitget: {
    modes: MODES,
    loans: LOANS,
    placeParams: (mode, loan, rest) => ({
      ...rest,
      marginMode: mode,
      loanType: loan === 'borrow' ? 'autoLoan' : loan === 'repay' ? 'autoRepay' : 'normal',
    }),
    // Without type: 'spot', ccxt's Bitget fetchOpenOrders / fetchCanceledAndClosedOrders
    // without a symbol falls through into the linear futures branch when defaultType is 'margin'.
    openListParams: (mode, rest) => ({ ...rest, type: 'spot', marginMode: mode }),
  },
  kucoin: {
    modes: MODES,
    loans: LOANS,
    placeParams: (mode, loan, rest) => ({
      ...rest,
      marginMode: mode,
      autoBorrow: loan === 'borrow',
      autoRepay: loan === 'repay',
    }),
  },
  bybit: {
    modes: ['cross'],
    loans: NO_REPAY_LOANS,
    // Bybit V5 spot margin uses category: 'spot' + isLeverage (0 or 1); ccxt does not
    // consume `marginMode` on Bybit and defaults symbol-less margin reads to `linear`.
    placeParams: (_mode, loan, rest) => ({
      ...omitKey(rest, 'category'),
      type: 'spot',
      isLeverage: loan === 'borrow' ? 1 : 0,
    }),
    openListParams: (_mode, rest) => ({ ...omitKey(rest, 'category'), type: 'spot' }),
    cancelParams: (_mode, rest) => ({ ...omitKey(rest, 'category'), type: 'spot' }),
    tradesParams: (_mode, rest) => ({ ...omitKey(rest, 'category'), type: 'spot' }),
  },
  okx: {
    modes: ['cross'],
    loans: NO_REPAY_LOANS,
    placeParams: (mode, _loan, rest) => ({ ...omitKey(rest, 'tdMode'), marginMode: mode }),
    // ccxt's OKX fetchOpenOrders does not call handleMarketTypeAndParams and does not
    // omit marginMode; closed/canceled/fills map type: 'margin' to instType: 'MARGIN'.
    openListParams: (_mode, rest) => ({ ...omitKey(rest, 'tdMode'), instType: 'MARGIN' }),
    historyListParams: (_mode, rest) => ({ ...omitKey(rest, 'tdMode'), type: 'margin' }),
    cancelParams: (_mode, rest) => omitKey(rest, 'tdMode'),
    tradesParams: (_mode, rest) => ({ ...omitKey(rest, 'tdMode'), type: 'margin' }),
  },
  gate: {
    modes: ['cross'],
    loans: LOANS,
    // Gate unified cross margin requires account: 'unified'; ccxt sends 'cross_margin'
    // for marginMode: 'cross' unless unifiedAccount: true is passed explicitly.
    placeParams: (mode, loan, rest) => ({
      ...omitKey(rest, 'account'),
      marginMode: mode,
      unifiedAccount: true,
      auto_borrow: loan === 'borrow',
      auto_repay: loan === 'repay',
    }),
    openListParams: (mode, rest) => ({ ...omitKey(rest, 'account'), marginMode: mode, unifiedAccount: true }),
    cancelParams: (mode, rest) => ({ ...omitKey(rest, 'account'), marginMode: mode, unifiedAccount: true }),
    tradesParams: (mode, rest) => ({ ...omitKey(rest, 'account'), marginMode: mode, unifiedAccount: true }),
  },
};

const PREFLIGHT_PASSTHROUGH: ReadonlySet<ErrorCode> = new Set([
  'EXCHANGE_ACCESS_DENIED',
  'EXCHANGE_IP_NOT_ALLOWED',
  'RATE_LIMITED',
  'BAD_SYMBOL',
]);

const placementLocks = new Map<string, Promise<void>>();
const UNCERTAIN_ORDER_HOLD_MS = 30_000;
const uncertainOkxNoLoan = new Map<string, { clOrdId?: string; symbol: string; expiresAt: number }>();
const exchangeObjectIds = new WeakMap<object, number>();
let nextExchangeObjectId = 1;

function accountLockKey(
  ex: MarginExchangeLike & Record<string, unknown>,
  canonical: string,
  config?: ProviderRequestConfig,
): string {
  const central = config ? centralAccountOf(config) : undefined;
  if (central) return `${canonical}:acct:${central}`;
  const rawKey =
    (typeof config?.apiKey === 'string' && config.apiKey) ||
    (typeof ex.apiKey === 'string' && ex.apiKey) ||
    '';
  if (rawKey) {
    const sub = typeof config?.subAccount === 'string' ? config.subAccount : '';
    const digest = createHash('sha256').update(`${rawKey}\0${sub}`).digest('hex');
    return `${canonical}:key:${digest}`;
  }
  let objId = exchangeObjectIds.get(ex);
  if (objId === undefined) {
    objId = nextExchangeObjectId++;
    exchangeObjectIds.set(ex, objId);
  }
  return `${canonical}:obj:${objId}`;
}

/**
 * Serializes margin order preflight and dispatch per account and spend currency
 * inside this server process so concurrent `loan: "none"` placements cannot
 * read the same free-balance snapshot and overspend it.
 */
async function withPlacementLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prev = placementLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => mine);
  placementLocks.set(key, tail);
  await prev;
  try {
    return await run();
  } finally {
    release();
    if (placementLocks.get(key) === tail) {
      placementLocks.delete(key);
    }
  }
}

function canonicalOf(ex?: MarginExchangeLike, fallback?: string): string {
  const id = exchangeIdOf(ex, fallback);
  return id ? canonicalExchangeId(id.trim().toLowerCase()) : '';
}

function ruleFor(exchangeId?: string): MarginRule | undefined {
  if (!exchangeId) return undefined;
  return RULES[canonicalExchangeId(exchangeId.trim().toLowerCase())];
}

/** Margin modes and loan choices the server accepts for this exchange and market (market.info, contract 1.34.0). */
export function marginOrderCapabilities(
  exchange: string,
  market: Market,
): { margin_modes: MarginMode[]; margin_loans: MarginLoan[] } {
  if (market !== 'margin') return { margin_modes: [], margin_loans: [] };
  const rule = ruleFor(exchange);
  if (!rule) return { margin_modes: [], margin_loans: [] };
  return { margin_modes: [...rule.modes], margin_loans: [...rule.loans] };
}

/** Whether a request targets a margin account, from either the provider config or the ccxt instance. */
export function isMarginMarket(marketType?: string, ex?: MarginExchangeLike): boolean {
  const fromConfig = marketType?.trim().toLowerCase() === 'margin';
  const fromInstance = typeof ex?.options?.defaultType === 'string' && ex.options.defaultType.trim().toLowerCase() === 'margin';
  return fromConfig || fromInstance;
}

/** Venue label for error messages, preferring the exchange display name over its id. */
export function marginVenueName(ex?: MarginExchangeLike, fallback?: string): string {
  for (const candidate of [ex?.name, ex?.id, fallback]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return 'This exchange';
}

function exchangeIdOf(ex?: MarginExchangeLike, fallback?: string): string | undefined {
  for (const candidate of [ex?.id, fallback]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

function refuseAction(action: MarginOrderAction, message: string): never {
  if (action === 'place') throw ContractError.of('NOT_SUPPORTED', `${message} The order was not sent.`);
  if (action === 'cancel') throw ContractError.of('NOT_SUPPORTED', `${message} The cancel was not sent.`);
  throw ContractError.of('NOT_SUPPORTED', message);
}

/** Refuses margin order placement, listing, cancellation or reading own trades with NOT_SUPPORTED before anything is sent. */
export function refuseMarginOrder(action: MarginOrderAction, venue?: string): never {
  const who = venue?.trim() || 'This exchange';
  if (action === 'place') refuseAction(action, `${who} does not support margin orders.`);
  if (action === 'cancel') refuseAction(action, `${who} does not support canceling margin orders.`);
  if (action === 'trades') refuseAction(action, `${who} does not support reading margin trades.`);
  refuseAction(action, `${who} does not support reading margin orders.`);
}

/** Refuses server-held conditional orders on margin because they could borrow while the owner is away. */
export function refuseMarginConditional(venue?: string): never {
  const who = venue?.trim() || 'This exchange';
  throw ContractError.of(
    'NOT_SUPPORTED',
    `${who} does not support server-held conditional orders on margin. The order was not sent.`,
  );
}

function validateMarginBase(
  action: MarginOrderAction,
  ex: MarginExchangeLike | undefined,
  fallbackExchangeId: string | undefined,
  params: Record<string, unknown>,
): { who: string; rule: MarginRule; mode: MarginMode; loan: MarginLoan; rest: Record<string, unknown> } {
  const who = marginVenueName(ex, fallbackExchangeId);
  const rule = ruleFor(exchangeIdOf(ex, fallbackExchangeId));
  if (!rule) refuseMarginOrder(action, who);

  const mode = typeof params.marginMode === 'string' ? params.marginMode.trim().toLowerCase() : '';
  if (mode !== 'cross' && mode !== 'isolated') {
    refuseAction(action, `${who} margin orders require an explicit margin mode.`);
  }
  if (!rule.modes.includes(mode)) {
    refuseAction(action, `${who} does not support ${mode} margin.`);
  }

  const { marginMode: _marginMode, marginLoan, reduceOnly, ...rest } = params;
  let loan: MarginLoan = 'none';

  if (action === 'place') {
    if (reduceOnly) {
      const hint = rule.loans.includes('repay') ? '; use loan: "repay" instead' : '';
      refuseAction(action, `${who} does not support reduce_only on margin orders${hint}.`);
    }
    if (
      rest.stopLossPrice !== undefined ||
      rest.takeProfitPrice !== undefined ||
      rest.triggerPrice !== undefined ||
      rest.stopPrice !== undefined ||
      rest.trigger === true ||
      rest.stop === true
    ) {
      refuseAction(action, `${who} does not support trigger orders on margin.`);
    }
    if (rest.takeProfit !== undefined || rest.stopLoss !== undefined) {
      refuseAction(action, `${who} does not support attached take profit or stop loss on margin.`);
    }
    const rawLoan = marginLoan === undefined ? 'none' : typeof marginLoan === 'string' ? marginLoan.trim().toLowerCase() : '';
    if (rawLoan !== 'none' && rawLoan !== 'borrow' && rawLoan !== 'repay') {
      refuseAction(action, `${who} does not support margin loan "${String(marginLoan)}".`);
    }
    if (!rule.loans.includes(rawLoan)) {
      refuseAction(action, `${who} does not support margin loan "${rawLoan}".`);
    }
    loan = rawLoan;
  }

  return { who, rule, mode, loan, rest };
}

/**
 * Validates a ccxt margin operation and builds the ccxt params to send.
 * Throws ContractError('NOT_SUPPORTED') before anything leaves the server for
 * unsupported exchanges, isolated/missing marginMode, triggers, attached exits,
 * reduceOnly, or unsupported loan choices.
 */
export function marginOrderParams(
  action: MarginOrderAction,
  ex: MarginExchangeLike | undefined,
  fallbackExchangeId: string | undefined,
  params: Record<string, unknown> = {},
): Record<string, unknown> {
  const { rule, mode, loan, rest } = validateMarginBase(action, ex, fallbackExchangeId, params);

  if (action === 'place') {
    return rule.placeParams(mode, loan, rest);
  }
  if (action === 'list') {
    return rule.openListParams ? rule.openListParams(mode, rest) : { ...rest, marginMode: mode };
  }
  if (action === 'cancel') {
    return rule.cancelParams ? rule.cancelParams(mode, rest) : { ...rest, marginMode: mode };
  }
  return rule.tradesParams ? rule.tradesParams(mode, rest) : { ...rest, marginMode: mode };
}

async function readPreflight<T>(run: () => Promise<T>, unavailableMessage: string): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ContractError) throw error;
    const mapped = toContractError(error);
    if (PREFLIGHT_PASSTHROUGH.has(mapped.body.code)) {
      throw ContractError.of(mapped.body.code, `${mapped.body.message.replace(/\.?$/, '.')} The order was not sent.`, {
        retryable: mapped.body.retryable,
      });
    }
    throw ContractError.of('INVALID_ORDER', `${unavailableMessage} The order was not sent.`, { retryable: true });
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isDerivativeMarket(market: Record<string, unknown> | undefined): boolean {
  if (!market) return false;
  if (
    market.contract === true ||
    market.swap === true ||
    market.future === true ||
    market.option === true
  ) {
    return true;
  }
  return typeof market.type === 'string' && market.type !== 'spot' && market.type !== 'margin';
}

function assertSpotMarginSymbol(
  ex: MarginExchangeLike & Record<string, unknown>,
  who: string,
  symbol: string,
  loadedMarket?: Record<string, unknown>,
): void {
  const markets = asRecord(ex.markets);
  const market = loadedMarket ?? asRecord(markets?.[symbol]);
  if (symbol.includes(':') || isDerivativeMarket(market)) {
    throw ContractError.of(
      'BAD_SYMBOL',
      `${who} margin orders require a spot margin pair, not a derivative contract ("${symbol}"). The order was not sent.`,
    );
  }
}

function numberToDecimalString(num: number): string {
  const str = String(num);
  if (!/[eE]/.test(str)) return str;
  const sign = str.startsWith('-') ? '-' : '';
  const unsigned = sign ? str.slice(1) : str;
  const [mantissa, expPart] = unsigned.toLowerCase().split('e');
  const exp = Number(expPart);
  const dot = mantissa!.indexOf('.');
  const digits = dot >= 0 ? mantissa!.slice(0, dot) + mantissa!.slice(dot + 1) : mantissa!;
  const fracLen = dot >= 0 ? mantissa!.length - dot - 1 : 0;
  const shift = exp - fracLen;
  if (shift >= 0) return `${sign}${digits}${'0'.repeat(shift)}`;
  const split = digits.length + shift;
  if (split > 0) return `${sign}${digits.slice(0, split)}.${digits.slice(split)}`;
  return `${sign}0.${'0'.repeat(-split)}${digits}`;
}

function decimalString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return undefined;
    if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return trimmed.replace(/^\+/, '');
    return numberToDecimalString(num);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return numberToDecimalString(value);
  }
  return undefined;
}

const preciseMul = (a: string, b: string): string => ccxt.Precise.stringMul(a, b) ?? '0';
const preciseSub = (a: string, b: string): string => ccxt.Precise.stringSub(a, b) ?? '0';
const preciseMin = (a: string, b: string): string => ccxt.Precise.stringMin(a, b) ?? '0';
const preciseMax = (a: string, b: string): string => ccxt.Precise.stringMax(a, b) ?? '0';

function formatDecimal(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') || '0' : value;
}

async function verifyBybitAccount(ex: Record<string, unknown>, who: string, loan: MarginLoan): Promise<void> {
  const getAccountInfo = ex.privateGetV5AccountInfo;
  if (typeof getAccountInfo !== 'function') {
    throw ContractError.of('INVALID_ORDER', `${who} account settings could not be read before placing the margin order. The order was not sent.`, {
      retryable: true,
    });
  }
  const info = await readPreflight(
    () => (getAccountInfo as () => Promise<unknown>).call(ex),
    `${who} account settings could not be read before placing the margin order.`,
  );
  const result = asRecord(asRecord(info)?.result);
  const rawUnifiedStatus = result?.unifiedMarginStatus;
  const unifiedStatus =
    typeof rawUnifiedStatus === 'number'
      ? rawUnifiedStatus
      : typeof rawUnifiedStatus === 'string' && rawUnifiedStatus.trim()
        ? Number(rawUnifiedStatus.trim())
        : Number.NaN;
  const marginMode = typeof result?.marginMode === 'string' ? result.marginMode.trim().toUpperCase() : '';
  if (!Number.isFinite(unifiedStatus) || !marginMode) {
    throw ContractError.of('INVALID_ORDER', `${who} account settings could not be read before placing the margin order. The order was not sent.`, {
      retryable: true,
    });
  }
  if (unifiedStatus < 3) {
    refuseAction(
      'place',
      `${who} cross margin orders require a Unified Trading Account (unifiedMarginStatus >= 3). Upgrade your account to Unified Trading Account on Bybit.`,
    );
  }
  if (marginMode !== 'REGULAR_MARGIN' && marginMode !== 'PORTFOLIO_MARGIN') {
    refuseAction(
      'place',
      `${who} account Margin Mode is ${marginMode}, which does not match cross margin. Switch Margin Mode to Cross Margin (REGULAR_MARGIN) on Bybit.`,
    );
  }

  if (loan === 'borrow') {
    const getSpotState = ex.privateGetV5SpotMarginTradeState;
    if (typeof getSpotState !== 'function') {
      throw ContractError.of('INVALID_ORDER', `${who} Spot Margin Trading status could not be read before placing the margin order. The order was not sent.`, {
        retryable: true,
      });
    }
    const state = await readPreflight(
      () => (getSpotState as () => Promise<unknown>).call(ex),
      `${who} Spot Margin Trading status could not be read before placing the margin order.`,
    );
    const stateResult = asRecord(asRecord(state)?.result);
    const rawSpotMarginMode = stateResult?.spotMarginMode;
    const spotMarginMode =
      typeof rawSpotMarginMode === 'string' || typeof rawSpotMarginMode === 'number'
        ? String(rawSpotMarginMode).trim()
        : '';
    if (spotMarginMode === '0') {
      refuseAction(
        'place',
        `${who} Spot Margin Trading (spotMarginMode) is off on this account. Turn on Spot Margin Trading on Bybit to place orders with loan: "borrow".`,
      );
    }
    if (spotMarginMode !== '1') {
      throw ContractError.of('INVALID_ORDER', `${who} Spot Margin Trading status could not be read before placing the margin order. The order was not sent.`, {
        retryable: true,
      });
    }
  }
}

async function resolveOkxSpendCurrency(
  ex: Record<string, unknown>,
  who: string,
  order: MarginPlaceOrder,
): Promise<string> {
  const loadMarkets = ex.loadMarkets;
  const marketFn = ex.market;
  if (typeof marketFn !== 'function') {
    throw ContractError.of('INVALID_ORDER', `${who} market metadata could not be read before placing the margin order. The order was not sent.`, {
      retryable: true,
    });
  }
  const side = order.side.trim().toLowerCase();
  if (side !== 'buy' && side !== 'sell') {
    throw ContractError.of('INVALID_ORDER', `${who} order side "${order.side}" could not be checked against the free balance for loan: "none". The order was not sent.`);
  }
  const market = await readPreflight(async () => {
    if (!ex.markets && typeof loadMarkets === 'function') {
      await (loadMarkets as () => Promise<unknown>).call(ex);
    }
    return asRecord((marketFn as (sym: string) => unknown).call(ex, order.symbol));
  }, `${who} market metadata could not be read before placing the margin order.`);
  assertSpotMarginSymbol(ex, who, order.symbol, market);
  const field = side === 'buy' ? 'quote' : 'base';
  const currency = typeof market?.[field] === 'string' ? (market[field] as string).trim() : '';
  if (!currency) {
    throw ContractError.of('INVALID_ORDER', `${who} market metadata could not be read before placing the margin order. The order was not sent.`);
  }
  return currency;
}

function serializeOrderNumber(
  ex: Record<string, unknown>,
  methodName: 'amountToPrecision' | 'priceToPrecision',
  symbol: string,
  value: number,
  invalidMessage: string,
): { text: string; num: number } {
  const fn = ex[methodName];
  let raw: unknown = value;
  if (typeof fn === 'function') {
    try {
      raw = (fn as (sym: string, val: number) => unknown).call(ex, symbol, value);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      const mapped = toContractError(error);
      if (PREFLIGHT_PASSTHROUGH.has(mapped.body.code)) {
        throw ContractError.of(mapped.body.code, `${mapped.body.message.replace(/\.?$/, '.')} The order was not sent.`, {
          retryable: mapped.body.retryable,
        });
      }
      throw ContractError.of('INVALID_ORDER', `${invalidMessage} The order was not sent.`);
    }
  }
  const text = decimalString(raw);
  const num = text !== undefined ? Number(text) : Number.NaN;
  if (!text || !ccxt.Precise.stringGt(text, '0') || !Number.isFinite(num) || num <= 0) {
    throw ContractError.of('INVALID_ORDER', `${invalidMessage} The order was not sent.`);
  }
  return { text, num };
}

async function verifyOkxFreeBalance(
  ex: Record<string, unknown>,
  who: string,
  order: MarginPlaceOrder,
  currency: string,
  borrowReason: string,
  settingHint: string,
): Promise<{ amount: number; price?: number }> {
  const getBalance = ex.privateGetAccountBalance;
  if (typeof getBalance !== 'function') {
    throw ContractError.of('INVALID_ORDER', `${who} free balance could not be read to verify loan: "none". The order was not sent.`, {
      retryable: true,
    });
  }

  const side = order.side.trim().toLowerCase();
  const type = order.type.trim().toLowerCase();

  // OKX cross-margin market buys are sized in base units with no per-order no-borrow flag or quote spend cap.
  // A best-ask ticker estimate cannot bound slippage across the book, so refuse unbounded market buys under loan: "none".
  if (side === 'buy' && type === 'market') {
    refuseAction(
      'place',
      `${who} market buy with loan: "none" cannot be guaranteed not to borrow while ${borrowReason}. Use a limit order, pass loan: "borrow", or change ${settingHint} on OKX.`,
    );
  }

  const serializedAmount = serializeOrderNumber(
    ex,
    'amountToPrecision',
    order.symbol,
    order.amount,
    `${who} order size could not be checked against the free balance for loan: "none".`,
  );

  let requiredStr: string;
  let normalizedPrice = order.price;
  if (side === 'sell') {
    requiredStr = serializedAmount.text;
  } else {
    if (order.price === undefined || !Number.isFinite(order.price) || order.price <= 0) {
      throw ContractError.of('INVALID_ORDER', `${who} limit buy requires a positive price. The order was not sent.`);
    }
    const serializedPrice = serializeOrderNumber(
      ex,
      'priceToPrecision',
      order.symbol,
      order.price,
      `${who} limit buy requires a positive price.`,
    );
    normalizedPrice = serializedPrice.num;
    requiredStr = preciseMul(serializedAmount.text, serializedPrice.text);
  }

  const response = await readPreflight(
    () => (getBalance as (p: Record<string, unknown>) => Promise<unknown>).call(ex, { ccy: currency }),
    `${who} free ${currency} balance could not be read to verify loan: "none".`,
  );
  const data = asRecord(response)?.data;
  const first = Array.isArray(data) ? asRecord(data[0]) : undefined;
  const details = first?.details;
  if (!Array.isArray(details)) {
    throw ContractError.of('INVALID_ORDER', `${who} free ${currency} balance could not be read to verify loan: "none". The order was not sent.`, {
      retryable: true,
    });
  }

  const match = details.find((entry) => {
    const item = asRecord(entry);
    return typeof item?.ccy === 'string' && item.ccy.trim().toUpperCase() === currency.toUpperCase();
  });

  let freeStr: string;
  if (!match) {
    freeStr = '0';
  } else {
    const item = asRecord(match)!;
    const availBal = decimalString(item.availBal);
    const cashBal = decimalString(item.cashBal);
    const frozenBal = preciseMax('0', decimalString(item.frozenBal) ?? '0');
    const cashFree = cashBal !== undefined ? preciseMax('0', preciseSub(cashBal, frozenBal)) : undefined;
    if (availBal !== undefined && cashFree !== undefined) {
      freeStr = preciseMax('0', preciseMin(availBal, cashFree));
    } else if (availBal !== undefined) {
      freeStr = preciseMax('0', availBal);
    } else if (cashFree !== undefined) {
      freeStr = cashFree;
    } else {
      throw ContractError.of('INVALID_ORDER', `${who} free ${currency} balance could not be read to verify loan: "none". The order was not sent.`, {
        retryable: true,
      });
    }
  }

  if (ccxt.Precise.stringGt(requiredStr, freeStr)) {
    throw ContractError.of(
      'INSUFFICIENT_FUNDS',
      `${who} account would borrow automatically (${borrowReason}), and the order needs ${formatDecimal(requiredStr)} ${currency} while only ${formatDecimal(freeStr)} ${currency} is free. Reduce the order size, pass loan: "borrow", or change ${settingHint} on OKX. The order was not sent.`,
    );
  }

  return {
    amount: serializedAmount.num,
    ...(normalizedPrice !== undefined ? { price: normalizedPrice } : {}),
  };
}

function isOkxOrderNotFound(error: unknown): boolean {
  if (error instanceof ContractError) return error.body.code === 'NOT_FOUND';
  if (toContractError(error).body.code === 'NOT_FOUND') return true;
  if (error instanceof Error) {
    if (error.name === 'OrderNotFound') return true;
    if (/\b51603\b/.test(error.message)) return true;
  }
  return false;
}

async function reconcileOkxUncertainOrder(
  ex: Record<string, unknown>,
  entry: { clOrdId?: string; symbol: string; expiresAt: number },
): Promise<boolean> {
  if (!entry.clOrdId) return false;
  const getTradeOrder = ex.privateGetTradeOrder;
  const fetchOrder = ex.fetchOrder;

  if (typeof getTradeOrder === 'function') {
    let rawInstId: unknown = marketIdOf(ex, entry.symbol);
    if (rawInstId === undefined && typeof ex.marketId === 'function') {
      try {
        rawInstId = (ex.marketId as (sym: string) => unknown).call(ex, entry.symbol);
      } catch {
        rawInstId = undefined;
      }
    }
    if (typeof rawInstId === 'string' && rawInstId) {
      try {
        const res = asRecord(
          await (getTradeOrder as (p: Record<string, unknown>) => Promise<unknown>).call(ex, {
            instId: rawInstId,
            clOrdId: entry.clOrdId,
          }),
        );
        const code = typeof res?.code === 'string' || typeof res?.code === 'number' ? String(res.code).trim() : '';
        const first = Array.isArray(res?.data) ? asRecord(res.data[0]) : undefined;
        const sCode =
          typeof first?.sCode === 'string' || typeof first?.sCode === 'number' ? String(first.sCode).trim() : '';
        if (code === '51603' || sCode === '51603') return true;
        return code === '0' && typeof first?.state === 'string' && first.state.trim().length > 0;
      } catch (error) {
        return isOkxOrderNotFound(error);
      }
    }
  }

  if (typeof fetchOrder === 'function') {
    try {
      const found = asRecord(
        await (fetchOrder as (id: string, sym: string, params: Record<string, unknown>) => Promise<unknown>).call(
          ex,
          '',
          entry.symbol,
          { clOrdId: entry.clOrdId },
        ),
      );
      if (!found) return false;
      const info = asRecord(found.info);
      return (
        (typeof found.status === 'string' && found.status.trim().length > 0) ||
        (typeof info?.state === 'string' && info.state.trim().length > 0) ||
        (typeof found.id === 'string' && found.id.trim().length > 0)
      );
    } catch (error) {
      return isOkxOrderNotFound(error);
    }
  }

  return false;
}

async function assertNoUncertainOkxOrder(
  ex: Record<string, unknown>,
  who: string,
  currency: string,
  lockKey: string,
): Promise<void> {
  const entry = uncertainOkxNoLoan.get(lockKey);
  if (!entry) return;
  if (Date.now() >= entry.expiresAt) {
    uncertainOkxNoLoan.delete(lockKey);
    return;
  }
  if (await reconcileOkxUncertainOrder(ex, entry)) {
    uncertainOkxNoLoan.delete(lockKey);
    return;
  }
  throw ContractError.of(
    'INVALID_ORDER',
    `${who} cannot verify free ${currency} balance for loan: "none" while a previous order's outcome is unconfirmed. Check open orders and retry shortly. The order was not sent.`,
    { retryable: true },
  );
}

async function verifyOkxAccount(
  ex: Record<string, unknown>,
  who: string,
  loan: MarginLoan,
  order: MarginPlaceOrder,
  currency: string,
): Promise<{ amount: number; price?: number; checkedFreeBalance: boolean }> {
  const unchanged = {
    amount: order.amount,
    ...(order.price !== undefined ? { price: order.price } : {}),
    checkedFreeBalance: false,
  };
  const getConfig = ex.privateGetAccountConfig;
  if (typeof getConfig !== 'function') {
    throw ContractError.of('INVALID_ORDER', `${who} account settings could not be read before placing the margin order. The order was not sent.`, {
      retryable: true,
    });
  }
  const response = await readPreflight(
    () => (getConfig as () => Promise<unknown>).call(ex),
    `${who} account settings could not be read before placing the margin order.`,
  );
  const data = asRecord(response)?.data;
  const cfg = Array.isArray(data) ? asRecord(data[0]) : undefined;
  const acctLv = typeof cfg?.acctLv === 'string' || typeof cfg?.acctLv === 'number' ? String(cfg.acctLv).trim() : '';
  if (!cfg || !acctLv) {
    throw ContractError.of('INVALID_ORDER', `${who} account settings could not be read before placing the margin order. The order was not sent.`, {
      retryable: true,
    });
  }

  if (acctLv === '1') {
    if (typeof cfg.enableSpotBorrow !== 'boolean') {
      throw ContractError.of('INVALID_ORDER', `${who} Spot borrowing setting could not be read before placing the margin order. The order was not sent.`, {
        retryable: true,
      });
    }
    if (!cfg.enableSpotBorrow) {
      refuseAction(
        'place',
        `${who} account is in Spot mode (acctLv 1) with Spot borrowing (enableSpotBorrow) off, which does not support cross margin orders. Turn on Spot borrowing (enableSpotBorrow) or switch Account mode on OKX.`,
      );
    }
    if (loan === 'none') {
      return {
        ...(await verifyOkxFreeBalance(
          ex,
          who,
          order,
          currency,
          'Spot borrowing (enableSpotBorrow) is on in Spot mode',
          'Spot borrowing (enableSpotBorrow)',
        )),
        checkedFreeBalance: true,
      };
    }
    return unchanged;
  }

  if (acctLv === '2') {
    if (loan === 'none') {
      return {
        ...(await verifyOkxFreeBalance(
          ex,
          who,
          order,
          currency,
          'cross margin in Futures mode (acctLv 2) borrows automatically',
          'Account mode',
        )),
        checkedFreeBalance: true,
      };
    }
    return unchanged;
  }

  if (acctLv === '3' || acctLv === '4') {
    const modeName = acctLv === '3' ? 'Multi-currency margin' : 'Portfolio margin';
    if (typeof cfg.autoLoan !== 'boolean') {
      throw ContractError.of('INVALID_ORDER', `${who} Auto-borrowing setting could not be read before placing the margin order. The order was not sent.`, {
        retryable: true,
      });
    }
    if (loan === 'borrow' && !cfg.autoLoan) {
      refuseAction(
        'place',
        `${who} Auto-borrowing (autoLoan) is off on this ${modeName} account. Turn on Auto-borrowing (autoLoan) in Account settings on OKX to place orders with loan: "borrow".`,
      );
    }
    if (loan === 'none' && cfg.autoLoan) {
      return {
        ...(await verifyOkxFreeBalance(
          ex,
          who,
          order,
          currency,
          `Auto-borrowing (autoLoan) is on in ${modeName} mode`,
          'Auto-borrowing (autoLoan)',
        )),
        checkedFreeBalance: true,
      };
    }
    return unchanged;
  }

  refuseAction('place', `${who} Account mode (acctLv ${acctLv}) does not support cross margin orders. Switch Account mode on OKX.`);
}

async function verifyGateAccount(ex: Record<string, unknown>, who: string): Promise<void> {
  const getUnifiedMode = ex.privateUnifiedGetUnifiedMode;
  if (typeof getUnifiedMode !== 'function') {
    throw ContractError.of('INVALID_ORDER', `${who} account mode could not be read before placing the margin order. The order was not sent.`, {
      retryable: true,
    });
  }
  const response = await readPreflight(
    () => (getUnifiedMode as () => Promise<unknown>).call(ex),
    `${who} account mode could not be read before placing the margin order.`,
  );
  const mode = typeof asRecord(response)?.mode === 'string' ? (asRecord(response)!.mode as string).trim().toLowerCase() : '';
  if (!mode) {
    throw ContractError.of('INVALID_ORDER', `${who} account mode could not be read before placing the margin order. The order was not sent.`, {
      retryable: true,
    });
  }
  if (mode !== 'multi_currency' && mode !== 'portfolio') {
    refuseAction(
      'place',
      `${who} Account Mode is ${mode}, which does not support unified cross margin orders. Switch Account Mode to Multi-Currency Margin (multi_currency) or Portfolio Margin (portfolio) in Unified Account settings on Gate.`,
    );
  }
}

/**
 * Validates a margin order against live exchange account settings (and free
 * balance when `loan: "none"` on an account that would auto-borrow) and runs
 * `dispatch` inside any required per-account/currency serialization guard.
 * Never changes any account setting on the exchange.
 */
export async function runMarginPlace<T>(
  ex: MarginExchangeLike & Record<string, unknown>,
  config: ProviderRequestConfig,
  order: MarginPlaceOrder,
  dispatch: (prepared: PreparedMarginOrder) => Promise<T>,
): Promise<T> {
  const { who, rule, mode, loan, rest } = validateMarginBase('place', ex, config.exchangeId, order.params ?? {});
  assertSpotMarginSymbol(ex, who, order.symbol);
  const canonical = canonicalOf(ex, config.exchangeId);
  if (mode === 'isolated') {
    await refuseIsolatedUta('place', canonical, ex);
  }
  const placeParams = rule.placeParams(mode, loan, rest);

  if (canonical === 'okx') {
    const currency = await resolveOkxSpendCurrency(ex, who, order);
    const lockKey = `${accountLockKey(ex, canonical, config)}:${currency.toUpperCase()}`;
    return withPlacementLock(lockKey, async () => {
      if (loan === 'none') {
        await assertNoUncertainOkxOrder(ex, who, currency, lockKey);
      }
      const normalized = await verifyOkxAccount(ex, who, loan, order, currency);
      const { checkedFreeBalance, ...preparedOrder } = normalized;
      try {
        return await dispatch({ ...preparedOrder, params: placeParams });
      } catch (error) {
        if (checkedFreeBalance && sentOnceError(error, 'orders.place').body.outcome === 'unknown') {
          const clOrdId =
            typeof placeParams.clOrdId === 'string' && placeParams.clOrdId.trim()
              ? placeParams.clOrdId.trim()
              : typeof placeParams.clientOrderId === 'string' && placeParams.clientOrderId.trim()
                ? placeParams.clientOrderId.trim()
                : undefined;
          uncertainOkxNoLoan.set(lockKey, {
            ...(clOrdId ? { clOrdId } : {}),
            symbol: order.symbol,
            expiresAt: Date.now() + UNCERTAIN_ORDER_HOLD_MS,
          });
        }
        throw error;
      }
    });
  }

  if (canonical === 'bybit') {
    await verifyBybitAccount(ex, who, loan);
  } else if (canonical === 'gate') {
    if (
      order.side.trim().toLowerCase() === 'buy' &&
      order.type.trim().toLowerCase() === 'market' &&
      order.price === undefined &&
      rest.cost === undefined
    ) {
      refuseAction(
        'place',
        `${who} margin market buy orders require quote-currency sizing on ${who}; use a limit order instead.`,
      );
    }
    await verifyGateAccount(ex, who);
  }

  return dispatch({
    amount: order.amount,
    ...(order.price !== undefined ? { price: order.price } : {}),
    params: placeParams,
  });
}

function marketIdOf(ex: Record<string, unknown>, symbol: string | undefined): string | undefined {
  if (!symbol) return undefined;
  const markets = ex.markets as Record<string, { id?: unknown } | undefined> | undefined;
  const id = markets?.[symbol]?.id;
  return typeof id === 'string' && id ? id : undefined;
}

async function refuseIsolatedUta(
  action: MarginOrderAction,
  canonical: string,
  ex: MarginExchangeLike & Record<string, unknown>,
): Promise<void> {
  if (canonical === 'bitget') {
    const who = marginVenueName(ex, canonical);
    const unified =
      action === 'place'
        ? await readPreflight(
            () => bitgetUnified(ex),
            `${who} account mode could not be read before placing the margin order.`,
          )
        : await bitgetUnified(ex);
    if (unified) refuseAction(action, 'Bitget unified accounts do not support isolated margin.');
  }
  if (canonical === 'kucoin') {
    const who = marginVenueName(ex, canonical);
    const unified =
      action === 'place'
        ? await readPreflight(
            () => kucoinUnified(ex),
            `${who} account mode could not be read before placing the margin order.`,
          )
        : await kucoinUnified(ex);
    if (unified) refuseAction(action, 'KuCoin unified accounts do not support isolated margin orders.');
  }
}

/** Resolves cancel-order params for a ccxt margin cancel, refusing isolated margin on Bitget UTA and KuCoin UTA. */
export async function prepareMarginCancel(
  ex: MarginExchangeLike & Record<string, unknown>,
  fallbackExchangeId: string | undefined,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const checked = marginOrderParams('cancel', ex, fallbackExchangeId, params);
  if (checked.marginMode === 'isolated') {
    await refuseIsolatedUta('cancel', canonicalOf(ex, fallbackExchangeId), ex);
  }
  return checked;
}

/**
 * Resolves open-order and order-history params for a ccxt margin listing after
 * the exchange instance is available, handling unified (UTA) and isolated
 * margin account quirks:
 * - Bitget UTA and KuCoin UTA do not support isolated margin orders and are
 *   refused with NOT_SUPPORTED before sending anything.
 * - Binance isolated margin requires a symbol; answer with a clear BAD_REQUEST.
 * - Bitget UTA cross `fetchUtaCanceledAndClosedOrders` defaults `category` to
 *   `USDT-FUTURES` when `symbol` is omitted, never sets `request.symbol` on
 *   the wire before `limit`, and leaks `type` if passed; passing
 *   `productType: 'SPOT'` (without `type`) plus `symbol` when given lets ccxt
 *   consume both `productType` and `marginMode` and send `category=MARGIN`
 *   (scoped to the symbol) with no extra query fields, while classic accounts
 *   keep `{ type: 'spot', marginMode }` cleanly.
 * - KuCoin UTA cross requires a `symbol` for margin open orders and history;
 *   answer with a clear `BAD_REQUEST` instead of ccxt's opaque `ArgumentsRequired`.
 * - OKX open orders require `instType: 'MARGIN'` directly while history calls
 *   map `type: 'margin'` to `instType: 'MARGIN'`.
 */
export async function prepareMarginList(
  ex: MarginExchangeLike & Record<string, unknown>,
  fallbackExchangeId: string | undefined,
  symbol: string | undefined,
  params: Record<string, unknown> = {},
  options: { includeHistory?: boolean } = {},
): Promise<{ openParams: Record<string, unknown>; historyParams: Record<string, unknown> }> {
  const { rule, mode, rest } = validateMarginBase('list', ex, fallbackExchangeId, params);
  const openParams = rule.openListParams ? rule.openListParams(mode, rest) : { ...rest, marginMode: mode };
  const historyParams = rule.historyListParams ? rule.historyListParams(mode, rest) : openParams;
  const canonical = canonicalOf(ex, fallbackExchangeId);

  if (mode === 'isolated') {
    await refuseIsolatedUta('list', canonical, ex);
    if (canonical === 'binance' && !symbol) {
      throw ContractError.of('BAD_REQUEST', 'Binance isolated margin requires a symbol to list orders.');
    }
    return { openParams, historyParams };
  }

  if (canonical === 'kucoin' && !symbol && (await kucoinUnified(ex))) {
    throw ContractError.of('BAD_REQUEST', 'KuCoin unified accounts require a symbol to list margin orders.');
  }

  if (canonical === 'bitget' && options.includeHistory && (await bitgetUnified(ex))) {
    const { type: _type, ...withoutType } = openParams;
    const marketId = marketIdOf(ex, symbol);
    return {
      openParams,
      historyParams: { ...withoutType, productType: 'SPOT', ...(marketId ? { symbol: marketId } : {}) },
    };
  }

  return { openParams, historyParams };
}

/**
 * Resolves own-trade params for a ccxt margin fills read after the exchange
 * instance is available. Refuses isolated margin on Bitget UTA and KuCoin UTA,
 * requires a symbol for isolated margin fills, and on Bitget UTA cross scopes
 * `GET /api/v3/trade/fills` to `category: 'MARGIN'` (and `symbol` when loaded)
 * so spot/futures fills never leak as margin trades.
 */
export async function prepareMarginTrades(
  ex: MarginExchangeLike & Record<string, unknown>,
  fallbackExchangeId: string | undefined,
  symbol: string | undefined,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const checked = marginOrderParams('trades', ex, fallbackExchangeId, params);
  const canonical = canonicalOf(ex, fallbackExchangeId);

  if (checked.marginMode === 'isolated') {
    await refuseIsolatedUta('trades', canonical, ex);
    if (!symbol) {
      throw ContractError.of('BAD_REQUEST', `${marginVenueName(ex, fallbackExchangeId)} isolated margin requires a symbol to read trades.`);
    }
    return checked;
  }

  if (canonical === 'bitget' && (await bitgetUnified(ex))) {
    const marketId = marketIdOf(ex, symbol);
    return { ...checked, category: 'MARGIN', ...(marketId ? { symbol: marketId } : {}) };
  }

  return checked;
}
