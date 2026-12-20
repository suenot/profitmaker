import { createStore } from 'solid-js';

/**
 * USD values of balances (ported from the React client's userBalancePricing):
 * stablecoins and other USD-pegged coins count 1:1, every other coin at the
 * bid of a listed USD-quoted spot market of the account's exchange. One price
 * per (exchange, coin), taken once and again after USD_PRICE_TTL_MS; while a
 * new price is taken the old one stays.
 */

/** Quotes tried in this order for a coin's USD price. */
export const USD_QUOTES = ['USDT', 'USDC', 'USD', 'BUSD'] as const;

/**
 * Coins valued 1:1 in USD: the USD-pegged ones only. The React list also held
 * EUR, GBP, JPY, CNH, CHF, AUD, CAD and BRL pegs, valued a yen coin at a
 * dollar; those are priced through their USD market like any other coin.
 */
export const USD_EQUIVALENTS: ReadonlySet<string> = new Set(['USDT', 'USDC', 'DAI', 'USDP', 'TUSD', 'PYUSD', 'BUSD', 'SUSD', 'USD']);

/** A price older than this is taken again. */
export const USD_PRICE_TTL_MS = 60_000;

export const STALE_PRICE_HINT = 'The last price update failed: the value uses the previous price';

export const priceKey = (exchange: string, currency: string): string => `${exchange.toLowerCase()}:${currency.toUpperCase()}`;

export const isUsdEquivalent = (currency: string): boolean => USD_EQUIVALENTS.has(currency.toUpperCase());

/** One coin's USD price on one exchange. */
export interface UsdUnitPrice {
  /** USD per unit; undefined when no listed USD market gave a bid. */
  price?: number;
  /** The market and bid it came from ("88379.44 USDT"). */
  rate?: string;
  /** The last update failed and `price` is the one before. */
  stale?: boolean;
  /** The first price could not be taken (the read failed); unlike a coin with no USD market, it may come later. */
  failed?: boolean;
  /** The first price is still being taken. */
  loading: boolean;
  /** Date.now() when it was taken. */
  pricedAt?: number;
}

/** A balance's USD value. */
export interface UsdValue {
  value?: number;
  stale?: boolean;
  /** No price yet because reading it failed. */
  failed?: boolean;
  loading: boolean;
}

/** Where prices come from: the spot symbols of an exchange and the bid of one of them. */
export interface PriceSource {
  spotSymbols(exchange: string): Promise<readonly string[]>;
  bid(exchange: string, symbol: string): Promise<number | null>;
}

type Resolved = { price?: number; rate?: string; failed: boolean };

export function createUsdPrices(src: PriceSource, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  const [prices, setPrices] = createStore<Record<string, UsdUnitPrice>>({});
  const inFlight = new Set<string>();
  // Each exchange's spot list, loaded once; an empty or failed load is not kept.
  const listed = new Map<string, Promise<ReadonlySet<string>>>();

  const listedOf = (exchange: string) => {
    const key = exchange.toLowerCase();
    let p = listed.get(key);
    if (!p) {
      p = src.spotSymbols(exchange).then(
        (symbols) => {
          const set = new Set(symbols.map((s) => s.trim().toUpperCase()));
          if (set.size === 0) listed.delete(key);
          return set;
        },
        (err: unknown) => {
          listed.delete(key);
          throw err;
        },
      );
      listed.set(key, p);
    }
    return p;
  };

  async function resolve(exchange: string, currency: string): Promise<Resolved> {
    let markets: ReadonlySet<string>;
    try {
      markets = await listedOf(exchange);
    } catch {
      return { failed: true };
    }
    const base = currency.toUpperCase();
    let failed = false;
    for (const quote of USD_QUOTES) {
      const symbol = `${base}/${quote}`;
      if (!markets.has(symbol)) continue;
      try {
        const bid = await src.bid(exchange, symbol);
        if (bid !== null && Number.isFinite(bid) && bid > 0) return { price: bid, rate: `${bid} ${quote}`, failed: false };
        // A listed market without a bid now: a failed update, not a coin without a market.
        failed = true;
      } catch {
        // Delisted since the list was read, or the read failed: try the next quote.
        failed = true;
      }
    }
    return { failed };
  }

  /** Takes the prices of these coins that are missing or older than the TTL. Call it from an event or an effect, never from a computation. */
  function want(assets: Iterable<{ exchange: string; currency: string }>): void {
    const t = now();
    for (const a of assets) {
      if (isUsdEquivalent(a.currency)) continue;
      const key = priceKey(a.exchange, a.currency);
      const old = prices[key];
      if (inFlight.has(key) || old?.loading || (old && t - (old.pricedAt ?? 0) < USD_PRICE_TTL_MS)) continue;
      inFlight.add(key);
      if (!old) setPrices((s) => void (s[key] = { loading: true }));
      void resolve(a.exchange, a.currency).then((r) => {
        inFlight.delete(key);
        setPrices((s) => {
          const prev = s[key];
          // A failed update keeps the previous price and says so; a coin with no USD market has none.
          s[key] =
            r.price === undefined && r.failed && prev?.price !== undefined
              ? { price: prev.price, rate: prev.rate, stale: true, loading: false, pricedAt: now() }
              : { price: r.price, rate: r.rate, ...(r.price === undefined && r.failed ? { failed: true } : {}), loading: false, pricedAt: now() };
        });
      });
    }
  }

  /** The USD value of an amount of a coin on an exchange (reactive). */
  function valueOf(exchange: string, currency: string, amount: number): UsdValue {
    if (isUsdEquivalent(currency)) return { value: amount, loading: false };
    const p = prices[priceKey(exchange, currency)];
    if (!p || p.loading) return { loading: true };
    return { ...(p.price !== undefined ? { value: amount * p.price } : {}), ...(p.stale ? { stale: true } : {}), ...(p.failed ? { failed: true } : {}), loading: false };
  }

  return { want, valueOf, price: (exchange: string, currency: string): UsdUnitPrice | undefined => prices[priceKey(exchange, currency)] };
}

export type UsdPrices = ReturnType<typeof createUsdPrices>;
