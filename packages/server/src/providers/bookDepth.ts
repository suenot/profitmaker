/**
 * How deep an order book to ask an exchange for (#392).
 *
 * A caller may ask for any number of levels, and some exchanges take only
 * certain ones. They get the nearest depth that covers the request, or their
 * deepest one; the answer is cut to the request later.
 */

/** Depths an exchange takes, smallest first. Any other number is refused. */
const STEPS: Record<string, readonly number[]> = {
  kucoin: [20, 100],
  kucoinfutures: [20, 100],
  htx: [5, 10, 20, 150],
  bitfinex: [1, 25, 100, 250],
};

/** Binance keeps such a list for contracts only; its spot market takes any number. */
const BINANCE = new Set(['binance', 'binanceusdm', 'binancecoinm']);
const BINANCE_CONTRACT_STEPS: readonly number[] = [5, 10, 20, 50, 100, 500, 1000];

/** Any number up to this one. Above it LBank answers an empty book and Deepcoin an error. */
const DEEPEST: Record<string, number> = { lbank: 200, deepcoin: 400 };

export function bookDepth(exchange: string, symbol: string, limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined;
  const steps = BINANCE.has(exchange) && symbol.includes(':') ? BINANCE_CONTRACT_STEPS : STEPS[exchange];
  if (steps) return steps.find((step) => step >= limit) ?? steps[steps.length - 1];
  return Math.min(limit, DEEPEST[exchange] ?? limit);
}
