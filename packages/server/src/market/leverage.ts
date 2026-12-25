import type { LeverageMarket as V1LeverageMarket, LeverageSetting as V1LeverageSetting } from '@profitmaker/types';
import type { LeverageMarket, LeverageSetting } from '@profitmaker/types/contract';
import { venueOf } from '../services/exchangeIds';
import { ContractError } from './errors';

type ContractKind = 'linear' | 'inverse';

/** What a contract settles in: linear in the quote currency, inverse in the base; null for a spot symbol and any other. */
export function contractKind(symbol: string): ContractKind | null {
  const [, base, quote, settle] = /^([^/]+)\/([^:]+):([^-]+)/.exec(symbol) ?? [];
  if (settle === undefined) return null;
  return settle === quote ? 'linear' : settle === base ? 'inverse' : null;
}

/** Exchanges whose orders carry their own leverage, by the contracts it is so for. */
const IN_ORDERS = new Map<string, ContractKind[]>([
  ['bitfinex', ['linear']],
  ['htx', ['inverse']],
  ['kucoin', ['linear', 'inverse']],
]);

/**
 * Whether each order of this contract carries its leverage (order_leverage in
 * market.info). Without one these exchanges take a default of their own, often
 * 1; everywhere else the leverage is a setting of the account.
 */
export function orderCarriesLeverage(exchange: string, symbol: string): boolean {
  const kind = contractKind(symbol);
  return kind !== null && (IN_ORDERS.get(venueOf(exchange))?.includes(kind) ?? false);
}

/** The leverage of an order in the parameter ccxt reads there: on Bitfinex a new order takes only the exchange's own name. */
export const orderLeverageParams = (exchange: string, leverage: number): Record<string, number> => ({ [venueOf(exchange) === 'bitfinex' ? 'lev' : 'leverage']: leverage });

/** Refuses a leverage the order cannot carry, before anything is sent or kept. */
export function checkOrderLeverage(o: { exchange: string; symbol: string; leverage?: number | undefined }): void {
  if (o.leverage === undefined || orderCarriesLeverage(o.exchange, o.symbol)) return;
  throw ContractError.of('NOT_SUPPORTED', `${o.exchange} takes no leverage with an order of ${o.symbol}; account.setLeverage changes the setting of a contract`);
}

/** Default pause between two leverage writes; a provider can set its own (leverageWriteDelayMs). */
export const LEVERAGE_WRITE_DELAY_MS = 100;

const n = (v: number | undefined): number | null => (v === undefined || !Number.isFinite(v) ? null : v);

export function toLeverageMarket(m: V1LeverageMarket): LeverageMarket {
  return { symbol: m.symbol, market_type: m.marketType, min_leverage: n(m.minLeverage), max_leverage: n(m.maxLeverage) };
}

export function toLeverageSetting(s: V1LeverageSetting): LeverageSetting {
  const mode = typeof s.marginMode === 'string' ? s.marginMode.toLowerCase() : '';
  return {
    symbol: s.symbol,
    leverage: n(s.leverage),
    long_leverage: n(s.longLeverage),
    short_leverage: n(s.shortLeverage),
    margin_mode: mode === 'cross' || mode === 'isolated' ? mode : null,
    source: s.source,
  };
}
