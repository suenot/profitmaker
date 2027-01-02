import ccxt from 'ccxt';
import type { NativeOrders } from '@profitmaker/types';
import { ContractError } from '../market/errors';
import { contractKind } from '../market/leverage';
import { venueOf } from '../services/exchangeIds';

/**
 * Trigger orders and attached exits, per exchange (#315).
 *
 * The adapter names a trigger by its direction: `stopLossPrice` fires against
 * the side of the order (a buy above, a sell below), `takeProfitPrice` with it.
 * ccxt reads both names as the exit of a position on some exchanges and drops
 * or refuses them on others, so each exchange gets the parameters that make it
 * keep the order that was asked for. A kind is listed here only when its
 * request was read field by field (ccxtTriggers.spec.ts): a trigger sent the
 * wrong way round fills at once, and a dropped stop loss leaves a position open.
 */

type Params = Record<string, unknown>;
type Kind = 'spot' | 'linear' | 'inverse';

export interface OrderRequest {
  symbol: string;
  type: string;
  side: string;
  params: Params;
}

interface Trigger extends OrderRequest {
  /** Parameters without the trigger price. */
  rest: Params;
  price: unknown;
  above: boolean;
}

interface Rule {
  /** Parameters of a trigger order; null where the exchange cannot take this one. */
  trigger?: (o: Trigger, ex: any) => Params | null | Promise<Params | null>;
  /** Parameters of an entry with a take profit or a stop loss; null where the exchange cannot take this one. */
  attached?: (o: OrderRequest) => Params | null;
  /** Lists that hold trigger orders the plain list of open orders leaves out. */
  lists?: (ex: any) => Params[];
  /** Where to cancel an order the plain cancel does not know. */
  cancels?: (ex: any) => Params[];
  /** Parameters of open orders asked for without a symbol. */
  everySymbol?: Params;
}

const TRIGGER: Params[] = [{ trigger: true }];
const asNamed = (o: OrderRequest): Params => o.params;
/** The price this server watches for the orders it keeps, instead of the mark price. */
const LAST: Params = { triggerPriceType: 'last' };
const BITGET_LAST: Params = { triggerType: 'fill_price' };

/** Adds fields to the exits themselves. */
const exitsWith =
  (more: Params) =>
  ({ params }: OrderRequest): Params => {
    const exits = ['takeProfit', 'stopLoss'].filter((k) => params[k]).map((k) => [k, { ...(params[k] as Params), ...more }]);
    return { ...params, ...Object.fromEntries(exits) };
  };

/** Reads the mode of the account once. ccxt itself takes a lost connection for a classic account and remembers it. */
export async function bitgetUnified(ex: any): Promise<boolean> {
  if (typeof ex.options?.uta !== 'boolean') {
    if (typeof ex.privateUtaGetV3AccountSettings !== 'function') return false;
    ex.options ??= {};
    ex.options.uta = await ex.privateUtaGetV3AccountSettings().then(
      () => true,
      (error: unknown) => {
        if (error instanceof ccxt.NetworkError) throw error;
        return false;
      },
    );
  }
  return ex.options.uta;
}
export const kucoinUnified = async (ex: any): Promise<boolean> => {
  if (typeof ex.options?.uta === 'boolean') return ex.options.uta;
  return typeof ex.isUTAEnabled === 'function' ? Boolean(await ex.isUTAEnabled()) : false;
};

/** OKX has a field of its own for the client id of a trigger order. */
const okxId = (params: Params): Params => (params.clientOrderId === undefined ? {} : { algoClOrdId: params.clientOrderId });
const okx: Rule = {
  // An order that may only close a position has a kind of its own there.
  trigger: ({ symbol, params, rest, price }) =>
    params.reduceOnly && contractKind(symbol) ? { ...params, ...okxId(params) } : { ...rest, triggerPrice: price, ...okxId(params) },
  attached: asNamed,
  lists: () => [...TRIGGER, { trigger: true, ordType: 'conditional,oco' }],
  cancels: () => TRIGGER,
};

const bybitContract: Rule = {
  trigger: ({ rest, price, above }) => ({ ...rest, triggerPrice: price, triggerDirection: above ? 'ascending' : 'descending' }),
  attached: asNamed,
};

const binanceContract: Rule = { trigger: asNamed, lists: () => TRIGGER, cancels: () => TRIGGER };

const gateContract: Rule = { trigger: asNamed, lists: () => TRIGGER, cancels: () => TRIGGER };

const kucoinContract: Rule = {
  trigger: async ({ params, rest, price, above }, ex) =>
    (await kucoinUnified(ex)) ? { ...params, ...LAST } : { ...rest, triggerPrice: price, stop: above ? 'up' : 'down', stopPriceType: 'TP' },
  // Its docs and ccxt disagree on which exit of a short is the upper one.
  attached: (o) => (o.side === 'buy' ? exitsWith(LAST)(o) : null),
  lists: (ex) => (ex.options?.uta ? [] : TRIGGER),
};

const bingxContract: Rule = { trigger: ({ params }) => ({ ...params, ...LAST }), attached: exitsWith(LAST) };

/** The amount of a market buy is read as money where this is used. */
const marketBuy = (o: OrderRequest) => o.type === 'market' && o.side === 'buy';

const RULES: Record<string, Partial<Record<Kind, Rule>>> = {
  binance: {
    spot: { trigger: asNamed, everySymbol: { type: 'spot' } },
    linear: { ...binanceContract, everySymbol: { type: 'swap', subType: 'linear' } },
    inverse: { ...binanceContract, everySymbol: { type: 'swap', subType: 'inverse' } },
  },
  bybit: {
    spot: {
      trigger: ({ rest, price }) => ({ ...rest, triggerPrice: price }),
      attached: (o) => (o.type === 'limit' ? o.params : null),
      cancels: () => [...TRIGGER, { orderFilter: 'tpslOrder' }],
    },
    linear: bybitContract,
    inverse: bybitContract,
  },
  okx: { spot: { ...okx, attached: (o) => (marketBuy(o) ? null : o.params) }, linear: okx, inverse: okx },
  bitget: {
    spot: {
      trigger: async (o, ex) => (marketBuy(o) || (await bitgetUnified(ex)) ? null : { ...o.rest, triggerPrice: o.price, ...BITGET_LAST }),
      lists: () => TRIGGER,
      cancels: () => TRIGGER,
    },
    linear: {
      // A unified account would take it as an ordinary order and fill it at once.
      trigger: async ({ rest, price }, ex) => ((await bitgetUnified(ex)) ? null : { ...rest, triggerPrice: price, ...BITGET_LAST }),
      attached: asNamed,
      lists: (ex) => (ex.options?.uta ? TRIGGER : [...TRIGGER, { trigger: true, planType: 'profit_loss' }]),
      cancels: (ex) => (ex.options?.uta ? TRIGGER : [...TRIGGER, { trigger: true, planType: 'profit_loss' }]),
    },
  },
  gate: {
    spot: { ...gateContract, trigger: (o) => (marketBuy(o) ? null : o.params) },
    linear: { ...gateContract, everySymbol: { type: 'swap' } },
    inverse: gateContract,
  },
  kucoin: {
    spot: {
      trigger: async ({ params }, ex) => ((await kucoinUnified(ex)) ? { ...params, ...LAST } : params),
      lists: (ex) => (ex.options?.uta ? [] : TRIGGER),
      cancels: (ex) => (ex.options?.uta ? [] : TRIGGER),
    },
    linear: kucoinContract,
    inverse: kucoinContract,
  },
  htx: {
    spot: {
      trigger: ({ type, rest, price, above }) => (type === 'limit' ? { ...rest, triggerPrice: price, operator: above ? 'gte' : 'lte' } : null),
    },
    inverse: {
      trigger: ({ type, rest, price, above }) => ({
        ...rest,
        triggerPrice: price,
        triggerType: above ? 'ge' : 'le',
        ...(type === 'market' ? { order_price_type: 'optimal_20' } : {}),
      }),
      lists: () => TRIGGER,
      cancels: () => TRIGGER,
    },
  },
  bingx: { spot: { trigger: asNamed }, linear: bingxContract, inverse: bingxContract },
  // Without a type ccxt sends the exits as limit orders at the trigger price: a fast move would jump over them.
  hyperliquid: { linear: { attached: exitsWith({ type: 'market' }) } },
};

/** Regional ids of an exchange, which speak its API. */
const REGIONS: Record<string, string> = { bybiteu: 'bybit', bybitid: 'bybit', myokx: 'okx', okxus: 'okx', gateeu: 'gate' };
const DATED = /-\d{6}$/;
const OPTION = /-[CP]$/;

function kindOf(ex: any, symbol?: string): Kind | null {
  const type = ex.options?.defaultType;
  if (type === 'margin') return null;
  if (symbol) return OPTION.test(symbol) ? null : (contractKind(symbol) ?? 'spot');
  if (type === undefined || type === 'spot') return 'spot';
  return type === 'delivery' || ex.options?.defaultSubType === 'inverse' ? 'inverse' : 'linear';
}

function ruleOf(ex: any, symbol?: string): Rule {
  const id = REGIONS[ex.id] ?? venueOf(String(ex.id ?? ''));
  const kind = kindOf(ex, symbol);
  // Dated coin-margined contracts of HTX have an endpoint of their own.
  if (!kind || (id === 'htx' && kind === 'inverse' && symbol && DATED.test(symbol))) return {};
  return RULES[id]?.[kind] ?? {};
}

/** What the exchange keeps itself for a market. */
export function nativeOrdersOf(ex: any, symbol: string): NativeOrders {
  const rule = ruleOf(ex, symbol);
  return { trigger_orders: rule.trigger !== undefined, attached_tp_sl: rule.attached !== undefined };
}

const refuse = (ex: any, o: OrderRequest, what: string) =>
  ContractError.of('NOT_SUPPORTED', `${ex.name ?? ex.id} does not take ${what} for a ${o.type} ${o.side} of ${o.symbol}; conditional.create keeps it on the server`);

/** The parameters ccxt needs for this order. Throws before anything is sent when the exchange would not do what is asked. */
export async function nativeOrderParams(ex: any, order: OrderRequest): Promise<Params> {
  const { params } = order;
  const breakout = params.stopLossPrice !== undefined;
  const triggered = breakout || params.takeProfitPrice !== undefined;
  const exits = params.takeProfit !== undefined || params.stopLoss !== undefined;
  if (!triggered && !exits) return params;

  const rule = ruleOf(ex, order.symbol);
  if (triggered && exits) throw refuse(ex, order, 'a trigger together with a take profit or a stop loss');
  if (exits) {
    const sent = rule.attached?.(order);
    if (!sent) throw refuse(ex, order, 'an attached take profit or stop loss');
    return sent;
  }
  const { stopLossPrice, takeProfitPrice, ...rest } = params;
  const sent = await rule.trigger?.({ ...order, rest, price: stopLossPrice ?? takeProfitPrice, above: (order.side === 'buy') === breakout }, ex);
  if (!sent) throw refuse(ex, order, 'a trigger price');
  return sent;
}

/** A trigger order as the plain ones are: its price in `triggerPrice`, its client id in `clientOrderId`. */
function asOpenOrder(order: any): any {
  const { stopLossPrice, takeProfitPrice, ...rest } = order;
  const only = stopLossPrice && takeProfitPrice ? undefined : (stopLossPrice ?? takeProfitPrice);
  const named = order.triggerPrice || !only ? order : { ...rest, triggerPrice: only };
  return named.clientOrderId ? named : { ...named, clientOrderId: order.info?.algoClOrdId };
}

/** Open orders, the trigger orders with them. Fails when one of the lists does: an order nobody sees is worse than an error. */
export async function readOpenOrders(ex: any, symbol?: string, since?: number, limit?: number, baseParams?: Params): Promise<any[]> {
  const rule = ruleOf(ex, symbol);
  const scope = { ...(symbol ? undefined : rule.everySymbol), ...baseParams };
  // ccxt refuses Binance without a symbol to warn of the weight of the request.
  if (!symbol && ex.options && venueOf(String(ex.id ?? '')) === 'binance') {
    ex.options.fetchOpenOrders = { ...ex.options.fetchOpenOrders, warnWithoutSymbol: false };
  }
  // The plain list first: it tells ccxt the account mode the other lists depend on.
  const plain: any[] = await ex.fetchOpenOrders(symbol, since, limit, scope);
  const more: any[][] = await Promise.all((rule.lists?.(ex) ?? []).map((params) => ex.fetchOpenOrders(symbol, since, limit, { ...scope, ...params })));
  const seen = new Set(plain.map((order) => order.id));
  return [...plain, ...more.flat().filter((order) => !seen.has(order.id)).map(asOpenOrder)];
}

/** Whether the exchange answered that it did not do it, so that asking elsewhere is safe. */
const isRefusal = (error: unknown) => error instanceof ccxt.ExchangeError && !(error instanceof ccxt.AuthenticationError);

/** Cancels an order by its id, a plain one or a trigger order: exchanges keep them apart, the caller does not know which it is. */
export async function cancelAnyOrder(
  ex: any,
  id: string,
  symbol?: string,
  baseParams?: Params,
  cancel: (id: string, symbol?: string, params?: Params) => Promise<unknown> = (orderId, sym, params) =>
    params ? ex.cancelOrder(orderId, sym, params) : ex.cancelOrder(orderId, sym),
): Promise<unknown> {
  let first: unknown;
  try {
    return await cancel(id, symbol, baseParams);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    first = error;
  }
  for (const params of ruleOf(ex, symbol).cancels?.(ex) ?? []) {
    try {
      const order: any = await cancel(id, symbol, baseParams ? { ...baseParams, ...params } : params);
      // Bitget answers a success that names no order when it does not know the id.
      if (order?.id) return order;
    } catch (error) {
      if (!isRefusal(error)) throw error;
    }
  }
  throw first;
}
