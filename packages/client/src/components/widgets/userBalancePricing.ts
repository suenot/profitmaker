import { useEffect, useMemo, useRef, useState } from 'react';
import type { MarketType, Ticker } from '../../types/dataProviders';

const USD_QUOTE_CURRENCIES = ['USDT', 'USDC', 'USD', 'BUSD'] as const;

const DIRECT_USD_EQUIVALENTS = new Set([
  'USDT', 'USDC', 'DAI', 'USDP', 'TUSD', 'PYUSD', 'BUSD', 'SUSD',
  'EURC', 'EURS', 'EURT', 'AEUR', 'EURCV', 'VEUR',
  'GBPT', 'TGBP', 'POUNDTOKEN',
  'GYEN', 'JPYC', 'CJPY',
  'CNHT', 'CNHC', 'TCNH',
  'VCHF', 'CCHF',
  'TAUD', 'AUDN',
  'QCAD', 'ECAD', 'TRUECAD',
  'BRL1', 'BBRL',
  'USD',
]);

type GetSymbolsForExchange = (
  exchange: string,
  limit?: number,
  marketType?: string,
) => Promise<string[]>;

type GetTickerWithRefresh = (
  exchange: string,
  symbol: string,
  market: MarketType,
  forceRefresh: boolean,
) => Promise<Ticker | null | undefined>;

export interface UsdPriceResult {
  value?: number;
  rate?: string;
  /** The ticker refresh failed and the price comes from an older cached ticker. */
  stale?: boolean;
}

/** One asset's USD unit price, cached per (exchange, currency) (#87). */
export interface UsdUnitPrice {
  /** USD per unit; undefined when no listed USD market gave a usable bid. */
  price?: number;
  rate?: string;
  stale?: boolean;
  /** First pricing in flight: nothing to show yet. */
  loading: boolean;
  /** Re-pricing in flight: the previous price stays on screen. */
  refreshing?: boolean;
  /** Date.now() when this price was taken. */
  pricedAt?: number;
}

/** A balance's USD value as a widget shows it. */
export interface UsdValue extends UsdPriceResult {
  loading: boolean;
}

/** A USD price older than this is re-priced from a fresh ticker (#80). */
export const USD_PRICE_TTL_MS = 60_000;

export const STALE_PRICE_HINT = 'Price refresh failed: showing the last known price (up to 10 minutes old)';

/** True when a cached price must be (re)taken: never priced, or expired and not already in flight. */
export const needsUsdReprice = (entry: UsdUnitPrice | undefined, now = Date.now()): boolean =>
  !entry || (!entry.loading && !entry.refreshing && now - (entry.pricedAt ?? 0) >= USD_PRICE_TTL_MS);

/**
 * A timestamp that advances every half TTL while the page is visible, so a
 * widget re-checks its cached USD values and re-prices the expired ones.
 */
export const useUsdRepriceClock = (): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') setNow(Date.now());
    }, USD_PRICE_TTL_MS / 2);
    return () => clearInterval(id);
  }, []);
  return now;
};

export type ListedSpotMarketLoader = (exchange: string) => Promise<ReadonlySet<string>>;

const normalizeSymbol = (symbol: string) => symbol.trim().toUpperCase();

export const getDirectUsdValue = (currency: string, amount: number): UsdPriceResult | undefined => {
  if (!DIRECT_USD_EQUIVALENTS.has(currency.toUpperCase())) return undefined;
  return { value: amount, rate: '1:1' };
};

/**
 * Loads each exchange's complete spot symbol list once. Empty and failed loads
 * are not cached, so a transient metadata failure can recover on the next
 * balance refresh while successful catalogs are reused for every asset.
 */
export const createListedSpotMarketLoader = (
  getSymbolsForExchange: GetSymbolsForExchange,
): ListedSpotMarketLoader => {
  const cache = new Map<string, Promise<ReadonlySet<string>>>();

  return async (exchange: string) => {
    const cacheKey = exchange.toLowerCase();
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    const request = getSymbolsForExchange(exchange, undefined, 'spot')
      .then((symbols) => {
        const listed = new Set(symbols.map(normalizeSymbol).filter(Boolean));
        if (listed.size === 0) cache.delete(cacheKey);
        return listed;
      })
      .catch((error) => {
        cache.delete(cacheKey);
        throw error;
      });

    cache.set(cacheKey, request);
    return request;
  };
};

/**
 * Resolves a balance through listed USD-quoted spot markets only. Missing
 * markets and stale/delisted ticker candidates are expected misses: they do
 * not produce widget errors and leave the USD value unavailable.
 */
export const resolveListedUsdPrice = async ({
  currency,
  amount,
  exchange,
  getListedSpotMarkets,
  getTickerWithRefresh,
}: {
  currency: string;
  amount: number;
  exchange: string;
  getListedSpotMarkets: ListedSpotMarketLoader;
  getTickerWithRefresh: GetTickerWithRefresh;
}): Promise<UsdPriceResult> => {
  let listedMarkets: ReadonlySet<string>;

  try {
    listedMarkets = await getListedSpotMarkets(exchange);
  } catch {
    return {};
  }

  const base = currency.toUpperCase();

  for (const quote of USD_QUOTE_CURRENCIES) {
    const symbol = `${base}/${quote}`;
    if (!listedMarkets.has(normalizeSymbol(symbol))) continue;

    try {
      const ticker = await getTickerWithRefresh(exchange, symbol, 'spot', false);
      const bid = ticker?.bid;
      if (typeof bid !== 'number' || !Number.isFinite(bid) || bid <= 0) continue;

      return {
        value: amount * bid,
        rate: `${bid.toFixed(6)} ${quote}`,
        ...(ticker?.stale ? { stale: true } : {}),
      };
    } catch {
      // The market may have been delisted after the catalog was loaded. Try the
      // next listed quote and otherwise keep valuation unavailable.
    }
  }

  return {};
};

export const usdPriceKey = (exchange: string, currency: string): string =>
  `${exchange.toLowerCase()}:${currency.toUpperCase()}`;

/** The keys to (re)price now: missing or expired, and not already in flight. */
export const keysToPrice = (
  keys: Iterable<string>,
  prices: ReadonlyMap<string, UsdUnitPrice>,
  inFlight: ReadonlySet<string>,
  now = Date.now(),
): string[] => [...keys].filter((key) => !inFlight.has(key) && needsUsdReprice(prices.get(key), now));

/** A balance's USD value from its asset's unit price: stablecoins 1:1, else amount × price. */
export const usdValueOf = (currency: string, amount: number, price: UsdUnitPrice | undefined): UsdValue => {
  const direct = getDirectUsdValue(currency, amount);
  if (direct) return { ...direct, loading: false };
  if (!price || price.loading) return { loading: true };
  return {
    value: price.price !== undefined ? amount * price.price : undefined,
    rate: price.rate,
    ...(price.stale ? { stale: true } : {}),
    loading: false,
  };
};

/**
 * USD unit prices for the assets a widget shows, keyed by usdPriceKey(). Prices
 * are taken in an effect, never during render, once per (exchange, currency):
 * a balance change does not refetch, since its value is amount × price. Every
 * price is re-taken after USD_PRICE_TTL_MS while the old one stays on screen,
 * and prices of assets no longer shown are dropped, so the cache stays bounded
 * by the asset list (#80, #87).
 */
export const useUsdUnitPrices = (
  assets: ReadonlyArray<{ exchange: string; currency: string }>,
  getListedSpotMarkets: ListedSpotMarketLoader,
  getTickerWithRefresh: GetTickerWithRefresh,
): ReadonlyMap<string, UsdUnitPrice> => {
  const [prices, setPrices] = useState<ReadonlyMap<string, UsdUnitPrice>>(() => new Map());
  const pricesRef = useRef(prices);
  pricesRef.current = prices;
  const inFlight = useRef(new Set<string>());
  const clock = useUsdRepriceClock();

  const wanted = useMemo(() => {
    const byKey = new Map<string, { exchange: string; currency: string }>();
    for (const asset of assets) {
      if (!DIRECT_USD_EQUIVALENTS.has(asset.currency.toUpperCase())) {
        byKey.set(usdPriceKey(asset.exchange, asset.currency), asset);
      }
    }
    return byKey;
  }, [assets]);
  // Content key: a new balance array with the same assets does not re-run the effect.
  const wantedKey = [...wanted.keys()].sort().join('|');

  useEffect(() => {
    setPrices((prev) => {
      if ([...prev.keys()].every((key) => wanted.has(key))) return prev;
      return new Map([...prev].filter(([key]) => wanted.has(key)));
    });

    const due = keysToPrice(wanted.keys(), pricesRef.current, inFlight.current);
    if (due.length === 0) return;

    setPrices((prev) => {
      const next = new Map(prev);
      for (const key of due) {
        const old = prev.get(key);
        next.set(key, old ? { ...old, refreshing: true } : { loading: true });
      }
      return next;
    });

    for (const key of due) {
      const asset = wanted.get(key);
      if (!asset) continue;
      inFlight.current.add(key);
      resolveListedUsdPrice({ ...asset, amount: 1, getListedSpotMarkets, getTickerWithRefresh })
        .catch((): UsdPriceResult => ({}))
        .then((result) => {
          inFlight.current.delete(key);
          setPrices((prev) => new Map(prev).set(key, {
            price: result.value,
            rate: result.rate,
            ...(result.stale ? { stale: true } : {}),
            loading: false,
            pricedAt: Date.now(),
          }));
        });
    }
    // `wanted` follows `assets` identity; `wantedKey` is its content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey, clock, getListedSpotMarkets, getTickerWithRefresh]);

  return prices;
};
