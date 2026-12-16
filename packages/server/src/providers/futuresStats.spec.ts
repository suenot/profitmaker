import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  pickContractMarket,
  parseIntervalHours,
  intervalFromHistory,
  nextFundingMs,
  toFuturesStats,
  readFuturesStats,
  clearFundingIntervalCache,
} from './futuresStats';

const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const H = 3_600_000;

const spot = { symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT', spot: true };
const linearSwap = { symbol: 'BTC/USDT:USDT', base: 'BTC', quote: 'USDT', settle: 'USDT', swap: true, linear: true, contractSize: 1 };
const inverseSwap = { symbol: 'BTC/USD:BTC', base: 'BTC', quote: 'USD', settle: 'BTC', swap: true, inverse: true, linear: false, contractSize: 100 };
const nearFuture = { symbol: 'BTC/USDT:USDT-261226', base: 'BTC', quote: 'USDT', settle: 'USDT', future: true, linear: true, contractSize: 1, expiry: NOW + 10 * 24 * H };
const farFuture = { ...nearFuture, symbol: 'BTC/USDT:USDT-270326', expiry: NOW + 100 * 24 * H };
const expired = { ...nearFuture, symbol: 'BTC/USDT:USDT-261212', expiry: NOW - 24 * H };
const option = { symbol: 'BTC/USDT:USDT-261226-100000-C', base: 'BTC', quote: 'USDT', option: true, swap: false, future: false };

const byId = (...ms: any[]) => Object.fromEntries(ms.map((m) => [m.symbol, m]));

describe('pickContractMarket', () => {
  it('keeps an exact contract symbol', () => {
    expect(pickContractMarket(byId(spot, linearSwap, inverseSwap), 'BTC/USD:BTC', NOW)?.symbol).toBe('BTC/USD:BTC');
  });

  it('resolves a spot pair to its linear perpetual', () => {
    expect(pickContractMarket(byId(spot, nearFuture, linearSwap), 'BTC/USDT', NOW)?.symbol).toBe('BTC/USDT:USDT');
  });

  it('falls back to the nearest live dated future, skipping expired ones and options', () => {
    expect(pickContractMarket(byId(spot, option, expired, farFuture, nearFuture), 'BTC/USDT', NOW)?.symbol)
      .toBe('BTC/USDT:USDT-261226');
  });

  it('parses the pair when the symbol is not a known market', () => {
    expect(pickContractMarket(byId(linearSwap), 'BTC/USDT', NOW)?.symbol).toBe('BTC/USDT:USDT');
  });

  it('returns null when the pair has no derivatives market', () => {
    expect(pickContractMarket(byId(spot), 'BTC/USDT', NOW)).toBeNull();
    expect(pickContractMarket(byId(spot), 'garbage', NOW)).toBeNull();
  });

  it('skips inactive contracts', () => {
    expect(pickContractMarket(byId({ ...linearSwap, active: false }), 'BTC/USDT', NOW)).toBeNull();
  });
});

describe('interval helpers', () => {
  it('parses ccxt interval strings', () => {
    expect(parseIntervalHours('8h')).toBe(8);
    expect(parseIntervalHours('30m')).toBe(0.5);
    expect(parseIntervalHours('1d')).toBe(24);
    expect(parseIntervalHours(undefined)).toBeUndefined();
    expect(parseIntervalHours('soon')).toBeUndefined();
  });

  it('measures the interval from the two latest settlements', () => {
    expect(intervalFromHistory([{ timestamp: NOW - 8 * H }, { timestamp: NOW - 16 * H }, { timestamp: NOW }])).toBe(8);
    expect(intervalFromHistory([{ timestamp: NOW }])).toBeUndefined();
    expect(intervalFromHistory([{ timestamp: NOW }, { timestamp: NOW - 3 * 24 * H }])).toBeUndefined();
  });

  it('takes the first settlement still ahead', () => {
    expect(nextFundingMs({ fundingTimestamp: NOW + H }, NOW)).toBe(NOW + H);
    expect(nextFundingMs({ fundingTimestamp: NOW - H, nextFundingTimestamp: NOW + 7 * H }, NOW)).toBe(NOW + 7 * H);
    expect(nextFundingMs({ fundingTimestamp: NOW - H }, NOW)).toBeUndefined();
  });
});

describe('toFuturesStats', () => {
  const base = { requestedSymbol: 'BTC/USDT', unsupported: [], failed: [], nowMs: NOW };

  it('converts times to µs and keeps the measured numbers', () => {
    const s = toFuturesStats({
      ...base,
      market: linearSwap,
      ticker: { last: 100_010, percentage: -1.5, quoteVolume: 9e9 },
      funding: { markPrice: 100_000, indexPrice: 99_950, fundingRate: 0.0001, nextFundingRate: 0.00012, fundingTimestamp: NOW + 2 * H, interval: '8h' },
      openInterest: { openInterestAmount: 80_000 },
    });
    expect(s).toMatchObject({
      symbol: 'BTC/USDT:USDT', kind: 'swap', linear: true, lastPrice: 100_010, markPrice: 100_000, indexPrice: 99_950,
      change24hPercent: -1.5, volume24hQuote: 9e9, fundingRate: 0.0001, predictedFundingRate: 0.00012,
      fundingIntervalHours: 8, nextFundingUs: (NOW + 2 * H) * 1000, openInterest: 80_000, asOfUs: NOW * 1000,
    });
    // value = contracts × contractSize × mark price
    expect(s.openInterestValue).toBe(80_000 * 100_000);
    expect(s.expiryUs).toBeUndefined();
  });

  it('values inverse open interest in contract face value', () => {
    const s = toFuturesStats({ ...base, market: inverseSwap, ticker: { last: 100_000 }, openInterest: { openInterestAmount: 5 } });
    expect(s.openInterestValue).toBe(500);
  });

  it('prefers the value the exchange reports', () => {
    const s = toFuturesStats({ ...base, market: linearSwap, ticker: { last: 1 }, openInterest: { openInterestAmount: 2, openInterestValue: 7 } });
    expect(s.openInterestValue).toBe(7);
  });

  it('reports expiry of a dated future', () => {
    const s = toFuturesStats({ ...base, market: nearFuture, ticker: { last: 1 } });
    expect(s.kind).toBe('future');
    expect(s.expiryUs).toBe(nearFuture.expiry * 1000);
  });
});

function fakeExchange(over: Record<string, any> = {}) {
  return {
    id: 'fakex',
    has: { fetchFundingRate: true, fetchOpenInterest: true, fetchFundingRateHistory: true },
    markets: byId(spot, linearSwap, nearFuture),
    loadMarkets: vi.fn(async () => undefined),
    fetchTicker: vi.fn(async (s: string) => ({ symbol: s, last: 100, percentage: 1, quoteVolume: 10 })),
    fetchFundingRate: vi.fn(async () => ({ fundingRate: 0.0001, fundingTimestamp: NOW + H, markPrice: 100 })),
    fetchOpenInterest: vi.fn(async () => ({ openInterestAmount: 3 })),
    fetchFundingRateHistory: vi.fn(async () => [{ timestamp: NOW - 8 * H }, { timestamp: NOW }]),
    ...over,
  };
}

describe('readFuturesStats', () => {
  beforeEach(() => clearFundingIntervalCache());

  it('reads the perpetual behind a spot pair and measures the interval once', async () => {
    const ex = fakeExchange();
    const s = await readFuturesStats(ex, 'BTC/USDT', () => NOW);
    expect(ex.fetchTicker).toHaveBeenCalledWith('BTC/USDT:USDT');
    expect(s).toMatchObject({ symbol: 'BTC/USDT:USDT', fundingRate: 0.0001, fundingIntervalHours: 8, openInterest: 3, unsupported: [], failed: [] });
    await readFuturesStats(ex, 'BTC/USDT', () => NOW + H);
    expect(ex.fetchFundingRateHistory).toHaveBeenCalledTimes(1);
  });

  it('lists what the exchange lacks and what failed', async () => {
    const ex = fakeExchange({
      has: { fetchFundingRate: true },
      fetchFundingRate: vi.fn(async () => { throw new Error('boom'); }),
    });
    const s = await readFuturesStats(ex, 'BTC/USDT', () => NOW);
    expect(s?.unsupported).toEqual(['openInterest']);
    expect(s?.failed).toEqual(['fundingRate']);
    expect(s?.lastPrice).toBe(100);
    expect(ex.fetchOpenInterest).not.toHaveBeenCalled();
  });

  it('asks no funding for a dated future', async () => {
    const ex = fakeExchange({ markets: byId(spot, nearFuture) });
    const s = await readFuturesStats(ex, 'BTC/USDT', () => NOW);
    expect(s?.kind).toBe('future');
    expect(ex.fetchFundingRate).not.toHaveBeenCalled();
    expect(s?.unsupported).toEqual([]);
  });

  it('returns null without a derivatives market', async () => {
    expect(await readFuturesStats(fakeExchange({ markets: byId(spot) }), 'BTC/USDT', () => NOW)).toBeNull();
  });

  it('throws when every call fails', async () => {
    const fail = vi.fn(async () => { throw new Error('down'); });
    const ex = fakeExchange({ fetchTicker: fail, fetchFundingRate: fail, fetchOpenInterest: fail });
    await expect(readFuturesStats(ex, 'BTC/USDT', () => NOW)).rejects.toThrow('down');
  });
});
