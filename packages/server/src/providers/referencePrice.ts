import ccxt from 'ccxt';
import { ContractError } from '../market/errors';
import { venueOf } from '../services/exchangeIds';

/**
 * Market orders where the exchange has none (#467).
 *
 * Hyperliquid takes limit orders only. ccxt makes a market order out of one
 * that fills at once or not at all, at a reference price plus or minus the
 * slippage it allows (5% by default). It wants that price from the caller.
 */

/** How long the price may take to arrive. After that nothing is sent. */
export const PRICE_PATIENCE_MS = 3_000;
/** How old the price may be when the order reaches the exchange, counted from the moment it was asked for. */
export const PRICE_MAX_AGE_MS = 5_000;

export interface PricedOrder {
  price: number | undefined;
  params: Record<string, unknown>;
}

const refusal = (ex: any, symbol: string) =>
  ContractError.of('INVALID_ORDER', `${ex.name ?? ex.id} takes a market order only with a current price, and the price of ${symbol} could not be read. The order was not sent.`, { retryable: true });

/**
 * The prices of a market that a builder runs (HIP-3), from its own venue. For
 * one such market ccxt asks every venue in turn, which takes longer than an
 * order may wait.
 */
async function builderPrices(ex: any, name: string) {
  const [meta, prices] = await ex.publicPostInfo({ type: 'metaAndAssetCtxs', dex: name.split(':')[0] });
  const at = meta.universe.findIndex((listed: { name: string }) => listed.name === name);
  return { markPrice: prices[at]?.markPx, last: prices[at]?.midPx };
}

/** The mark price, or the last one; undefined when the exchange gives neither in time. */
async function readPrice(ex: any, symbol: string): Promise<number | undefined> {
  const read = async () => {
    // Nothing to do unless the markets could not be loaded when the instance was made.
    await ex.loadMarkets();
    const { type, info, baseName } = ex.market(symbol);
    if (info?.hip3) return builderPrices(ex, baseName);
    // Without a type ccxt asks for every market of the exchange.
    return ex.fetchTicker(symbol, { type });
  };
  let patience: ReturnType<typeof setTimeout> | undefined;
  try {
    const ticker: any = await Promise.race([
      read(),
      new Promise<undefined>((resolve) => (patience = setTimeout(() => resolve(undefined), PRICE_PATIENCE_MS))),
    ]);
    return [ticker?.markPrice, ticker?.last].map(Number).find((price) => Number.isFinite(price) && price > 0);
  } catch (error) {
    if (error instanceof ccxt.BadSymbol) throw error;
    console.warn(`[orders] ${ex.id} price of ${symbol} failed:`, error instanceof Error ? error.message : error);
    return undefined;
  } finally {
    clearTimeout(patience);
  }
}

/** The price and the parameters to send an order with. Throws before anything is sent when a price is needed and cannot be read. */
export async function withReferencePrice(ex: any, order: PricedOrder & { symbol: string; type: string }): Promise<PricedOrder> {
  const { symbol, type, price, params } = order;
  if (type !== 'market' || venueOf(String(ex.id ?? '')) !== 'hyperliquid') return { price, params };
  // What a market order does not fill must never rest at the price with the slippage: ccxt would keep a GTC there.
  // Hyperliquid has no fill-or-kill, and a market order cannot wait on the book.
  const { timeInForce, postOnly, ...rest } = params;
  const tif = String(timeInForce ?? 'IOC').toUpperCase();
  if (postOnly || (tif !== 'IOC' && tif !== 'GTC')) {
    throw ContractError.of('NOT_SUPPORTED', `${ex.name ?? ex.id} does not take a market order that is ${postOnly ? 'post only' : tif}. The order was not sent.`);
  }
  const asked = Date.now();
  const reference = await readPrice(ex, symbol);
  if (reference === undefined) throw refusal(ex, symbol);
  // ccxt may have more to ask before it sends the order. The exchange itself refuses one that comes too late.
  return { price: reference, params: { ...rest, timeInForce: 'IOC', expiresAfter: asked + PRICE_MAX_AGE_MS } };
}
