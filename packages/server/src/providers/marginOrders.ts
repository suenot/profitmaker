import type { MarginLoan, MarginMode, Market } from '@profitmaker/types/contract';
import { ContractError } from '../market/errors';
import { canonicalExchangeId } from '../services/exchangeIds';
import { bitgetUnified, kucoinUnified } from './ccxtTriggers';

/**
 * Margin orders on ccxt (#468, #494).
 *
 * The server hands `market: 'margin'` to ccxt as `options.defaultType = 'margin'`,
 * which ccxt ignores when placing, listing or canceling orders unless
 * `marginMode` (`cross` or `isolated`) and venue-specific borrowing parameters
 * are given.
 *
 * Cross margin orders, order listings, cancels and own trades are allowed only
 * for exchanges listed in `RULES` below, always sending an explicit loan choice
 * (including for `none`). Everything else — other exchanges, `isolated`,
 * missing `marginMode`, trigger orders, attached exits, `reduceOnly`, and
 * server-held conditional orders — is refused with NOT_SUPPORTED before
 * anything leaves the server.
 */

export type MarginOrderAction = 'place' | 'list' | 'cancel' | 'trades';

interface MarginExchangeLike {
  id?: unknown;
  name?: unknown;
  options?: { defaultType?: unknown };
}

interface MarginRule {
  modes: readonly MarginMode[];
  loans: readonly MarginLoan[];
  /** Venue-specific loan parameters for placing an order; always explicit, including `none`. */
  loanParams: (loan: MarginLoan) => Record<string, unknown>;
  /** Extra ccxt params needed when listing margin orders (e.g. Bitget symbol-less routing). */
  listParams?: Record<string, unknown>;
}

const LOANS: readonly MarginLoan[] = ['none', 'borrow', 'repay'];

const RULES: Record<string, MarginRule> = {
  binance: {
    modes: ['cross'],
    loans: LOANS,
    loanParams: (loan) => ({
      sideEffectType: loan === 'borrow' ? 'MARGIN_BUY' : loan === 'repay' ? 'AUTO_REPAY' : 'NO_SIDE_EFFECT',
    }),
  },
  bitget: {
    modes: ['cross'],
    loans: LOANS,
    loanParams: (loan) => ({
      loanType: loan === 'borrow' ? 'autoLoan' : loan === 'repay' ? 'autoRepay' : 'normal',
    }),
    // Without type: 'spot', ccxt's Bitget fetchOpenOrders / fetchCanceledAndClosedOrders
    // without a symbol falls through into the linear futures branch when defaultType is 'margin'.
    listParams: { type: 'spot' },
  },
  kucoin: {
    modes: ['cross'],
    loans: LOANS,
    loanParams: (loan) => ({
      autoBorrow: loan === 'borrow',
      autoRepay: loan === 'repay',
    }),
  },
};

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

  const { marginLoan, reduceOnly, ...rest } = params;

  if (action === 'place') {
    if (reduceOnly) {
      refuseAction(action, `${who} does not support reduce_only on margin orders; use loan: "repay" instead.`);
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
    return { ...rest, marginMode: mode, ...rule.loanParams(rawLoan) };
  }

  if (action === 'list') {
    return { ...rest, ...rule.listParams, marginMode: mode };
  }

  return { ...rest, marginMode: mode };
}

function marketIdOf(ex: Record<string, unknown>, symbol: string | undefined): string | undefined {
  if (!symbol) return undefined;
  const markets = ex.markets as Record<string, { id?: unknown } | undefined> | undefined;
  const id = markets?.[symbol]?.id;
  return typeof id === 'string' && id ? id : undefined;
}

/**
 * Resolves open-order and order-history params for a ccxt margin listing after
 * the exchange instance is available, handling unified (UTA) account quirks:
 * - Bitget UTA `fetchUtaCanceledAndClosedOrders` defaults `category` to
 *   `USDT-FUTURES` when `symbol` is omitted, never sets `request.symbol` on
 *   the wire before `limit`, and leaks `type` if passed; passing
 *   `productType: 'SPOT'` (without `type`) plus `symbol` when given lets ccxt
 *   consume both `productType` and `marginMode` and send `category=MARGIN`
 *   (scoped to the symbol) with no extra query fields, while classic accounts
 *   keep `{ type: 'spot', marginMode }` cleanly.
 * - KuCoin UTA requires a `symbol` for margin open orders and history; answer
 *   with a clear `BAD_REQUEST` instead of ccxt's opaque `ArgumentsRequired`.
 */
export async function prepareMarginList(
  ex: MarginExchangeLike & Record<string, unknown>,
  fallbackExchangeId: string | undefined,
  symbol: string | undefined,
  params: Record<string, unknown> = {},
  options: { includeHistory?: boolean } = {},
): Promise<{ openParams: Record<string, unknown>; historyParams: Record<string, unknown> }> {
  const openParams = marginOrderParams('list', ex, fallbackExchangeId, params);
  const id = exchangeIdOf(ex, fallbackExchangeId);
  const canonical = id ? canonicalExchangeId(id.trim().toLowerCase()) : '';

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

  return { openParams, historyParams: openParams };
}

/**
 * Resolves own-trade params for a ccxt margin fills read after the exchange
 * instance is available. On Bitget UTA, ccxt's `fetchMyTrades` consumes
 * `marginMode` and calls `GET /api/v3/trade/fills` without `category` or
 * `symbol`, which would otherwise expose spot/futures fills as margin trades;
 * scoping to `category: 'MARGIN'` (and `symbol` when loaded) keeps UTA fills
 * isolated while leaving classic Bitget untouched.
 */
export async function prepareMarginTrades(
  ex: MarginExchangeLike & Record<string, unknown>,
  fallbackExchangeId: string | undefined,
  symbol: string | undefined,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const checked = marginOrderParams('trades', ex, fallbackExchangeId, params);
  const id = exchangeIdOf(ex, fallbackExchangeId);
  const canonical = id ? canonicalExchangeId(id.trim().toLowerCase()) : '';

  if (canonical === 'bitget' && (await bitgetUnified(ex))) {
    const marketId = marketIdOf(ex, symbol);
    return { ...checked, category: 'MARGIN', ...(marketId ? { symbol: marketId } : {}) };
  }

  return checked;
}
