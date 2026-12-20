import { describe, expect, it } from 'vitest';
import {
  AssetFeedError,
  buildChartDataRequest,
  coinFromTradingPair,
  latestIndexPoint,
  moodFromIndex,
  parseChartDataResponse,
  summarizeAttention,
} from './assetfeed';

describe('coinFromTradingPair', () => {
  it('takes the base of a slash pair, spot or swap', () => {
    expect(coinFromTradingPair('BTC/USDT')).toBe('BTC');
    expect(coinFromTradingPair('eth/usdc:usdc')).toBe('ETH');
    expect(coinFromTradingPair('ETH/BTC')).toBe('ETH');
  });

  it('strips a known quote from a joined symbol', () => {
    expect(coinFromTradingPair('SOLUSDT')).toBe('SOL');
    expect(coinFromTradingPair('DOGEFDUSD')).toBe('DOGE');
  });

  it('does not eat a coin that is itself a quote currency', () => {
    expect(coinFromTradingPair('BTC')).toBe('BTC');
    expect(coinFromTradingPair('USDT')).toBe('USDT');
    // A bare quote currency that ends in another one stays whole.
    expect(coinFromTradingPair('BUSD')).toBe('BUSD');
    expect(coinFromTradingPair('FDUSD')).toBe('FDUSD');
    expect(coinFromTradingPair('BUSDUSDT')).toBe('BUSD');
  });

  it('answers null for nothing', () => {
    expect(coinFromTradingPair(undefined)).toBeNull();
    expect(coinFromTradingPair('   ')).toBeNull();
    expect(coinFromTradingPair('/USDT')).toBeNull();
  });
});

describe('buildChartDataRequest', () => {
  it('puts the key in the Bearer header and the asset in the query, never the key in the URL', () => {
    const request = buildChartDataRequest({ coin: 'BTC', kind: 'mentions', days: 30, apiKey: 'secret-key' });
    const url = new URL(request.url);

    expect(url.origin + url.pathname).toBe('https://api.assetfeed.com/api/v2/get_chart_data');
    expect(url.searchParams.get('class')).toBe('crypto');
    expect(url.searchParams.get('identifier')).toBe('BTC');
    expect(url.searchParams.get('kind')).toBe('mentions');
    expect(url.searchParams.get('days')).toBe('30');
    expect(request.headers.Authorization).toBe('Bearer secret-key');
    expect(request.url).not.toContain('secret-key');
  });

  it('accepts another base URL without a double slash', () => {
    const request = buildChartDataRequest({ coin: 'ETH', kind: 'index', days: 7, apiKey: 'k', baseUrl: 'http://localhost:8000/api/v2/' });
    expect(request.url.startsWith('http://localhost:8000/api/v2/get_chart_data?')).toBe(true);
  });
});

describe('parseChartDataResponse', () => {
  const ok = {
    success: true,
    data: {
      asset: { class: 'crypto', identifier: 'bitcoin', name: 'Bitcoin' },
      kind: 'index',
      unit: 'index points (0 = very bearish, 100 = very bullish)',
      days: 7,
      series: [
        { date: '2026-12-06', value: 55 },
        { date: '2026-12-07', value: null },
        { date: '2026-12-08', value: 'oops' },
      ],
    },
  };

  it('reads the series and turns a null or non-number into null, not zero', () => {
    const parsed = parseChartDataResponse(200, ok, 'index');
    expect(parsed.series).toEqual([
      { date: '2026-12-06', value: 55 },
      { date: '2026-12-07', value: null },
      { date: '2026-12-08', value: null },
    ]);
    expect(parsed.days).toBe(7);
  });

  it.each([
    [401, 'invalid_key'],
    [429, 'limit_reached'],
    [402, 'limit_reached'],
    [422, 'unknown_asset'],
    [500, 'unavailable'],
  ])('maps status %i to %s', (status, code) => {
    expect(() => parseChartDataResponse(status, { success: false, error: { code: 'x', message: 'why' } }, 'mentions'))
      .toThrowError(expect.objectContaining({ code, message: 'why' }));
  });

  it('is an unavailable error for a 200 without data', () => {
    expect(() => parseChartDataResponse(200, { success: true }, 'mentions')).toThrow(AssetFeedError);
    expect(() => parseChartDataResponse(200, 'not json', 'mentions')).toThrow(AssetFeedError);
  });
});

describe('moodFromIndex', () => {
  it.each([
    [75, 'bullish'],
    [61, 'bullish'],
    [60, 'neutral'],
    [40, 'neutral'],
    [39, 'bearish'],
    [0, 'bearish'],
    [null, 'unknown'],
    [undefined, 'unknown'],
    [Number.NaN, 'unknown'],
  ])('reads %s as %s', (value, mood) => {
    expect(moodFromIndex(value as number | null | undefined)).toBe(mood);
  });
});

describe('summarizeAttention', () => {
  const days = (values: Array<number | null>) => values.map((value, i) => ({ date: `d${i}`, value }));

  it('flags a day with at least twice the usual mentions', () => {
    const summary = summarizeAttention(days([10, 12, 8, 10, 30]));
    expect(summary?.latest).toBe(30);
    expect(summary?.baseline).toBe(10);
    expect(summary?.ratio).toBe(3);
    expect(summary?.isSpike).toBe(true);
  });

  it('does not flag a normal day', () => {
    expect(summarizeAttention(days([10, 12, 8, 10, 14]))?.isSpike).toBe(false);
  });

  it('does not call 3 mentions against a baseline of 1 a spike', () => {
    expect(summarizeAttention(days([1, 1, 1, 1, 3]))?.isSpike).toBe(false);
  });

  it('has no ratio without a baseline, and no summary without data', () => {
    expect(summarizeAttention(days([7]))).toEqual({
      latest: 7,
      latestDate: 'd0',
      isLatestDay: true,
      baseline: 0,
      ratio: null,
      isSpike: false,
    });
    expect(summarizeAttention(days([0, 0, 4]))?.ratio).toBeNull();
    expect(summarizeAttention([])).toBeNull();
    expect(summarizeAttention(days([null, null]))).toBeNull();
  });

  it('does not present an earlier day as today when today has no count', () => {
    const summary = summarizeAttention(days([10, 12, 8, 40, null]));
    expect(summary?.latest).toBe(40);
    expect(summary?.latestDate).toBe('d3');
    expect(summary?.isLatestDay).toBe(false);
    expect(summary?.isSpike).toBe(false);
  });

  it('keeps a real zero today apart from a missing count', () => {
    const zero = summarizeAttention(days([10, 12, 8, 0]));
    expect(zero?.latest).toBe(0);
    expect(zero?.isLatestDay).toBe(true);
    expect(summarizeAttention(days([10, 12, 8, null]))?.isLatestDay).toBe(false);
  });
});

describe('latestIndexPoint', () => {
  it('skips trailing days without enough posts', () => {
    expect(latestIndexPoint([
      { date: 'a', value: 48 },
      { date: 'b', value: 52 },
      { date: 'c', value: null },
    ])).toEqual({ date: 'b', value: 52 });
  });

  it('is null when no day has a value', () => {
    expect(latestIndexPoint([{ date: 'a', value: null }])).toBeNull();
    expect(latestIndexPoint([])).toBeNull();
  });
});
