import type { MarketInfo } from '@profitmaker/types/contract';
import type { TradeTarget } from './orders';

/**
 * The leverage an order carries. Some exchanges (market.info order_leverage,
 * contract 1.29.0) do not keep a leverage for the account and the pair: each
 * order names its own, and one without it goes out on the exchange's default.
 * The terminal remembers the last one per account and instrument.
 */

/** The contract limit of the field in orders.place. */
export const MAX_ORDER_LEVERAGE = 1000;
/** How many accounts and instruments keep a leverage; the oldest one goes first. */
export const MAX_KEPT_LEVERAGES = 200;

/**
 * The kind of contract that names its leverage in each order; null where the
 * order has none (spot, or an exchange that keeps it as a setting), undefined
 * while market.info has not answered.
 */
export type LeverageTerms = 'swap' | 'future' | null | undefined;

export const leverageTerms = (i: Pick<MarketInfo, 'order_leverage' | 'expiry_ts_us'>): 'swap' | 'future' | null =>
  i.order_leverage !== true ? null : i.expiry_ts_us ? 'future' : 'swap';

export const leverageKey = (t: TradeTarget): string => JSON.stringify([t.account_id, t.exchange, t.market, t.symbol]);

const isLeverage = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_ORDER_LEVERAGE;

/** A typed leverage: a whole number the contract takes, or null. */
export function readLeverage(text: string): number | null {
  const s = text.trim();
  const n = /^\d{1,4}$/.test(s) ? Number(s) : NaN;
  return isLeverage(n) ? n : null;
}

/** The remembered leverages out of a stored document; what is not one is left out. */
export function loadLeverages(data: unknown): Record<string, number> {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return {};
  return Object.fromEntries(Object.entries(data).filter((e): e is [string, number] => isLeverage(e[1])).slice(-MAX_KEPT_LEVERAGES));
}

/** The remembered leverages with one set, or forgotten (null). The one set last is the last to go. */
export function withLeverage(kept: Readonly<Record<string, number>>, key: string, leverage: number | null): Record<string, number> {
  const others = Object.entries(kept).filter(([k]) => k !== key);
  return Object.fromEntries(leverage === null ? others : [...others, [key, leverage] as const].slice(-MAX_KEPT_LEVERAGES));
}
