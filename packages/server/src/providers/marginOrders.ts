import { ContractError } from '../market/errors';

/**
 * Margin orders on ccxt (#468).
 *
 * The server hands `market: 'margin'` to ccxt as `options.defaultType = 'margin'`,
 * which ccxt 4.5.99 ignores when placing, listing or canceling orders unless
 * `marginMode` (`cross` or `isolated`) and venue-specific borrowing parameters
 * are given. Without them, requests silently go to the spot endpoints (or to
 * linear futures when listing open orders without a symbol).
 *
 * Until the contract and order form let the owner choose cross vs isolated
 * margin and automatic borrowing, ccxt refuses margin order operations with
 * NOT_SUPPORTED before anything leaves the server.
 */

export type MarginOrderAction = 'place' | 'list' | 'cancel' | 'trades';

interface MarginExchangeLike {
  id?: unknown;
  name?: unknown;
  options?: { defaultType?: unknown };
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

/** Refuses margin order placement, listing, cancellation or reading own trades with NOT_SUPPORTED before anything is sent. */
export function refuseMarginOrder(action: MarginOrderAction, venue?: string): never {
  const who = venue?.trim() || 'This exchange';
  if (action === 'place') {
    throw ContractError.of(
      'NOT_SUPPORTED',
      `${who} does not support margin orders yet; cross or isolated margin and borrowing are not set. The order was not sent.`,
    );
  }
  if (action === 'cancel') {
    throw ContractError.of(
      'NOT_SUPPORTED',
      `${who} does not support canceling margin orders yet. The cancel was not sent.`,
    );
  }
  if (action === 'trades') throw ContractError.of('NOT_SUPPORTED', `${who} does not support reading margin trades yet.`);
  throw ContractError.of('NOT_SUPPORTED', `${who} does not support reading margin orders yet.`);
}
