import { describe, expect, it, vi } from 'vitest';
import {
  createListedSpotMarketLoader,
  getDirectUsdValue,
  keysToPrice,
  needsUsdReprice,
  resolveListedUsdPrice,
  usdValueOf,
  USD_PRICE_TTL_MS,
} from './userBalancePricing';

describe('user balance USD pricing', () => {
  it('treats an unlisted asset as a quiet miss without probing ticker endpoints', async () => {
    const getSymbolsForExchange = vi.fn().mockResolvedValue([
      'BTC/USDT',
      'ETH/USDC',
    ]);
    const getTickerWithRefresh = vi.fn();
    const getListedSpotMarkets = createListedSpotMarketLoader(getSymbolsForExchange);

    const result = await resolveListedUsdPrice({
      currency: 'PORT3',
      amount: 0.078,
      exchange: 'bybit',
      getListedSpotMarkets,
      getTickerWithRefresh,
    });

    expect(result).toEqual({});
    expect(getTickerWithRefresh).not.toHaveBeenCalled();
  });

  it('uses a listed USDT market and preserves the cached ticker call contract', async () => {
    const getListedSpotMarkets = vi.fn().mockResolvedValue(new Set(['BTC/USDT']));
    const getTickerWithRefresh = vi.fn().mockResolvedValue({ bid: 64_000 });

    const result = await resolveListedUsdPrice({
      currency: 'BTC',
      amount: 0.25,
      exchange: 'bybit',
      getListedSpotMarkets,
      getTickerWithRefresh,
    });

    expect(result).toEqual({ value: 16_000, rate: '64000.000000 USDT' });
    expect(getTickerWithRefresh).toHaveBeenCalledOnce();
    expect(getTickerWithRefresh).toHaveBeenCalledWith('bybit', 'BTC/USDT', 'spot', false);
  });

  it('falls back only through listed quote markets when a ticker has no usable bid', async () => {
    const getListedSpotMarkets = vi.fn().mockResolvedValue(new Set([
      'ETH/USDT',
      'ETH/USDC',
    ]));
    const getTickerWithRefresh = vi.fn()
      .mockResolvedValueOnce({ bid: 0 })
      .mockResolvedValueOnce({ bid: 3_200 });

    const result = await resolveListedUsdPrice({
      currency: 'ETH',
      amount: 2,
      exchange: 'bybit',
      getListedSpotMarkets,
      getTickerWithRefresh,
    });

    expect(result).toEqual({ value: 6_400, rate: '3200.000000 USDC' });
    expect(getTickerWithRefresh.mock.calls.map((call) => call[1])).toEqual([
      'ETH/USDT',
      'ETH/USDC',
    ]);
  });

  it('reuses a successful spot catalog for valid assets on the same exchange', async () => {
    const getSymbolsForExchange = vi.fn().mockResolvedValue([
      'BTC/USDT',
      'ETH/USDT',
    ]);
    const getListedSpotMarkets = createListedSpotMarketLoader(getSymbolsForExchange);

    const [first, second] = await Promise.all([
      getListedSpotMarkets('bybit'),
      getListedSpotMarkets('bybit'),
    ]);

    expect(first.has('BTC/USDT')).toBe(true);
    expect(second.has('ETH/USDT')).toBe(true);
    expect(getSymbolsForExchange).toHaveBeenCalledOnce();
    expect(getSymbolsForExchange).toHaveBeenCalledWith('bybit', undefined, 'spot');
  });

  it('keeps direct USD-equivalent assets at one-to-one without market lookup', () => {
    expect(getDirectUsdValue('USDT', 99.5)).toEqual({ value: 99.5, rate: '1:1' });
    expect(getDirectUsdValue('BTC', 1)).toBeUndefined();
  });
});

describe('USD value freshness (#80)', () => {
  const now = 1_000_000_000;

  it('prices a value that was never priced', () => {
    expect(needsUsdReprice(undefined, now)).toBe(true);
  });

  it('does not start a second pricing while one is in flight', () => {
    expect(needsUsdReprice({ loading: true }, now)).toBe(false);
    expect(needsUsdReprice({ loading: false, price: 1, refreshing: true, pricedAt: now - 10 * USD_PRICE_TTL_MS }, now)).toBe(false);
  });

  it('keeps a value younger than USD_PRICE_TTL_MS and re-prices an older one', () => {
    expect(needsUsdReprice({ loading: false, price: 1, pricedAt: now - USD_PRICE_TTL_MS + 1 }, now)).toBe(false);
    expect(needsUsdReprice({ loading: false, price: 1, pricedAt: now - USD_PRICE_TTL_MS }, now)).toBe(true);
    expect(needsUsdReprice({ loading: false, pricedAt: now - USD_PRICE_TTL_MS }, now)).toBe(true);
  });

  it('passes a stale ticker through as a stale USD value', async () => {
    const result = await resolveListedUsdPrice({
      currency: 'BTC',
      amount: 1,
      exchange: 'bybit',
      getListedSpotMarkets: vi.fn().mockResolvedValue(new Set(['BTC/USDT'])),
      getTickerWithRefresh: vi.fn().mockResolvedValue({ bid: 50_000, stale: true }),
    });
    expect(result).toEqual({ value: 50_000, rate: '50000.000000 USDT', stale: true });
  });
});

describe('USD values from per-asset unit prices (#87)', () => {
  it('values stablecoins 1:1 without a price', () => {
    expect(usdValueOf('USDT', 12.5, undefined)).toEqual({ value: 12.5, rate: '1:1', loading: false });
  });

  it('multiplies the amount by the unit price and keeps the stale mark', () => {
    expect(usdValueOf('BTC', 0.5, { price: 60_000, rate: '60000.000000 USDT', loading: false })).toEqual({
      value: 30_000, rate: '60000.000000 USDT', loading: false,
    });
    expect(usdValueOf('BTC', 2, { price: 10, rate: 'r', stale: true, loading: false, refreshing: true })).toEqual({
      value: 20, rate: 'r', stale: true, loading: false,
    });
  });

  it('is loading until the first price lands, and unpriced after a miss', () => {
    expect(usdValueOf('BTC', 1, undefined)).toEqual({ loading: true });
    expect(usdValueOf('BTC', 1, { loading: true })).toEqual({ loading: true });
    expect(usdValueOf('PORT3', 1, { loading: false, pricedAt: 1 })).toEqual({ value: undefined, rate: undefined, loading: false });
  });

  it('plans only missing or expired keys that are not in flight', () => {
    const now = 10 * USD_PRICE_TTL_MS;
    const prices = new Map([
      ['bybit:BTC', { price: 1, loading: false, pricedAt: now - 1 }],
      ['bybit:ETH', { price: 1, loading: false, pricedAt: now - USD_PRICE_TTL_MS }],
      ['bybit:SOL', { loading: true }],
    ]);
    expect(keysToPrice(['bybit:BTC', 'bybit:ETH', 'bybit:SOL', 'bybit:XRP', 'bybit:ADA'], prices, new Set(['bybit:ADA']), now))
      .toEqual(['bybit:ETH', 'bybit:XRP']);
  });
});
