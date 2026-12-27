import { readFileSync } from 'node:fs';
import ccxt from 'ccxt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sentOnceError } from '../market/errors';
import { PRICE_MAX_AGE_MS, PRICE_PATIENCE_MS } from './referencePrice';

/**
 * Market orders on Hyperliquid as the exchange receives them (#467). The real
 * ccxt class runs here, only its transport is replaced.
 */

const ccxtInstance = { current: null as any };
vi.mock('../services/ccxtCache', () => ({ getCCXTInstance: async () => ccxtInstance.current }));

const { ccxtProviderFactory } = await import('./ccxtProvider');

const PERP = 'BTC/USDC:USDC';
const SPOT = 'PURR/USDC';
const BUILDER = 'XYZ-TSLA/USDC:USDC';
const MARKETS = [
  ...JSON.parse(readFileSync(new URL('../testing/ccxtMarkets.json', import.meta.url), 'utf8')).hyperliquid,
  { id: 'PURR/USDC', symbol: SPOT, base: 'PURR', quote: 'USDC', baseId: '10000', baseName: 'PURR', quoteId: 'USDC', type: 'spot', spot: true, swap: false, contract: false, active: true, precision: { amount: 1, price: 1e-5 }, limits: {} },
  { id: '110001', symbol: BUILDER, base: 'XYZ-TSLA', quote: 'USDC', settle: 'USDC', baseId: '110001', baseName: 'xyz:TSLA', quoteId: 'USDC', settleId: 'USDC', type: 'swap', spot: false, swap: true, contract: true, linear: true, contractSize: 1, active: true, precision: { amount: 0.001, price: 0.01 }, limits: {}, info: { hip3: true } },
];

const perpPrices = (prices: object) => [{ universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }] }, [prices]];
const spotPrices = (prices: object) => [
  { universe: [{ name: 'PURR/USDC', index: 0, tokens: [1, 0] }], tokens: [{ name: 'USDC', index: 0, szDecimals: 8 }, { name: 'PURR', index: 1, szDecimals: 0 }] },
  [{ coin: 'PURR/USDC', ...prices }],
];
const PRICES: Record<string, unknown> = {
  metaAndAssetCtxs: perpPrices({ markPx: '100000', midPx: '100010' }),
  spotMetaAndAssetCtxs: spotPrices({ markPx: '0.2', midPx: '0.21' }),
};

type Answer = (type: string) => unknown;
/** `answer` replies to a read of the prices, by its type. */
function hyperliquid(answer: Answer = (type) => PRICES[type]) {
  const ex = new (ccxt as any).hyperliquid({
    walletAddress: '0x' + '1'.repeat(40),
    privateKey: '0x' + '2'.repeat(64),
    enableRateLimit: false,
    options: { builderFee: false, refSet: true, enableUnifiedMargin: false },
  });
  ex.setMarkets(structuredClone(MARKETS), { USDC: { id: 'USDC', code: 'USDC', precision: 1e-8 } });
  const reads: string[] = [];
  const orders: any[] = [];
  ex.AbortError ??= class extends Error {};
  ex.FetchError ??= class extends Error {};
  ex.fetchImplementationLoading = Promise.resolve();
  ex.fetchImplementation = async (_address: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    if (body.action?.type === 'order') orders.push(body);
    if (body.action) return new Response(JSON.stringify({ status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 1 } }] } } }));
    reads.push(body.type);
    return new Response(JSON.stringify((await answer(body.type)) ?? null));
  };
  ccxtInstance.current = ex;
  return { reads, orders };
}

const place = async (o: { symbol?: string; type?: string; side?: 'buy' | 'sell'; amount?: number; price?: number; params?: Record<string, unknown> }) =>
  (await ccxtProviderFactory.create({ exchange: 'test' } as any)).trading!.createOrder(o.symbol ?? PERP, o.type ?? 'market', o.side ?? 'buy', o.amount ?? 0.01, o.price, o.params);

const refused = async (order: Promise<unknown>) => {
  const error = await order.then(() => null, (e: unknown) => e);
  // Nobody has to look for the order: it is known that it was not sent.
  expect(sentOnceError(error, 'orders.place').body).toMatchObject({ code: 'INVALID_ORDER', message: expect.stringContaining('was not sent') });
  expect(sentOnceError(error, 'orders.place').body.outcome).toBeUndefined();
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a market order on Hyperliquid', () => {
  it.each([
    [PERP, 'buy', '105000'],
    [PERP, 'sell', '95000'],
    [SPOT, 'buy', '0.21'],
    [SPOT, 'sell', '0.19'],
  ] as const)('%s %s is a limit that fills at once, up to 5%% from the mark price', async (symbol, side, limit) => {
    const { orders } = hyperliquid();
    await place({ symbol, side, amount: symbol === SPOT ? 100 : 0.01 });
    expect(orders).toHaveLength(1);
    expect(orders[0].action.orders).toMatchObject([{ b: side === 'buy', p: limit, r: false, t: { limit: { tif: 'Ioc' } } }]);
  });

  it('reads the prices of its own kind of market, each time anew', async () => {
    const { reads, orders } = hyperliquid();
    await place({});
    await place({});
    await place({ symbol: SPOT, amount: 100 });
    expect(reads.filter((type) => type in PRICES)).toEqual(['metaAndAssetCtxs', 'metaAndAssetCtxs', 'spotMetaAndAssetCtxs']);
    expect(orders).toHaveLength(3);
  });

  it('asks only the venue of a market that a builder runs', async () => {
    const { orders } = hyperliquid();
    const ask = vi.fn(async (_request: object) => [{ universe: [{ name: 'xyz:GOLD' }, { name: 'xyz:TSLA' }] }, [{ markPx: '4000' }, { markPx: '400', midPx: '401' }]]);
    ccxtInstance.current.publicPostInfo = ask;
    await place({ symbol: BUILDER, amount: 1 });
    expect(ask.mock.calls.filter(([request]) => 'dex' in request)).toEqual([[{ type: 'metaAndAssetCtxs', dex: 'xyz' }]]);
    expect(orders[0].action.orders).toMatchObject([{ a: 110001, b: true, p: '420', t: { limit: { tif: 'Ioc' } } }]);
  });

  it('is refused when the venue of the builder does not list the market', async () => {
    const { orders } = hyperliquid();
    ccxtInstance.current.publicPostInfo = async () => [{ universe: [{ name: 'xyz:GOLD' }] }, [{ markPx: '4000' }]];
    await refused(place({ symbol: BUILDER, amount: 1 }));
    expect(orders).toEqual([]);
  });

  it('takes the price in the middle of the book where there is no mark price', async () => {
    const { orders } = hyperliquid(() => perpPrices({ midPx: '90000' }));
    await place({});
    expect(orders[0].action.orders[0].p).toBe('94500');
  });

  it('keeps its other parameters and its attached exits', async () => {
    const { orders } = hyperliquid();
    await place({ params: { takeProfit: { triggerPrice: 120_000 }, stopLoss: { triggerPrice: 80_000 } } });
    await place({ side: 'sell', params: { reduceOnly: true } });
    expect(orders[0].action.orders).toMatchObject([
      { b: true, p: '105000', t: { limit: { tif: 'Ioc' } } },
      { b: false, r: true, t: { trigger: { isMarket: true, triggerPx: '120000', tpsl: 'tp' } } },
      { b: false, r: true, t: { trigger: { isMarket: true, triggerPx: '80000', tpsl: 'sl' } } },
    ]);
    expect(orders[1].action.orders).toMatchObject([{ b: false, r: true, p: '95000' }]);
  });

  it.each(['GTC', 'IOC', 'gtc', undefined])('never rests on the book: time in force %s goes out as IOC', async (timeInForce) => {
    const { orders } = hyperliquid();
    await place({ params: timeInForce ? { timeInForce } : {} });
    expect(orders[0].action.orders).toMatchObject([{ p: '105000', t: { limit: { tif: 'Ioc' } } }]);
  });

  it.each([{ timeInForce: 'FOK' }, { postOnly: true }, { postOnly: true, timeInForce: 'GTC' }])('is refused with %o, which Hyperliquid cannot do', async (params) => {
    const { reads, orders } = hyperliquid();
    await expect(place({ params })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') } });
    expect(reads).toEqual([]);
    expect(orders).toEqual([]);
  });

  it('expires at the exchange 5 seconds after the price was asked for, not after it came', async () => {
    vi.useFakeTimers();
    const { orders } = hyperliquid((type) => new Promise((resolve) => setTimeout(() => resolve(PRICES[type]), 1_000)));
    const asked = Date.now();
    const placed = place({});
    await vi.advanceTimersByTimeAsync(1_000);
    await placed;
    expect(orders[0].expiresAfter).toBe(asked + PRICE_MAX_AGE_MS);
  });

  it('says when the exchange does not list the symbol', async () => {
    const { orders } = hyperliquid();
    const error = await place({ symbol: 'NOPE/USDC:USDC' }).then(() => null, (e: unknown) => e);
    expect(sentOnceError(error, 'orders.place').body).toMatchObject({ code: 'BAD_SYMBOL' });
    expect(orders).toEqual([]);
  });

  it('loads the markets first when that failed before', async () => {
    const { orders } = hyperliquid();
    const ex = ccxtInstance.current;
    const { markets, markets_by_id } = ex;
    Object.assign(ex, { markets: undefined, markets_by_id: undefined });
    ex.loadMarkets = vi.fn(async () => Object.assign(ex, { markets, markets_by_id }).markets);
    await place({});
    expect(orders).toHaveLength(1);
  });

  it('is refused when the markets cannot be loaded', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { orders } = hyperliquid();
    Object.assign(ccxtInstance.current, { markets: undefined, markets_by_id: undefined, loadMarkets: async () => { throw new ccxt.NetworkError('down'); } });
    await refused(place({}));
    expect(orders).toEqual([]);
  });

  it.each([
    ['the exchange fails', () => { throw new Error('down'); }],
    ['the market has no price', () => perpPrices({ markPx: null, midPx: null })],
    ['the price is zero', () => perpPrices({ markPx: '0', midPx: '0' })],
    ['the market is missing from the answer', () => [{ universe: [] }, []]],
  ] as [string, Answer][])('is refused when %s', async (_why, answer) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { orders } = hyperliquid(answer);
    await refused(place({}));
    expect(orders).toEqual([]);
  });

  it('is refused when the price takes too long, also if it comes later', async () => {
    vi.useFakeTimers();
    let arrive!: (prices: unknown) => void;
    const { orders } = hyperliquid(() => new Promise((resolve) => (arrive = resolve)));
    const done = refused(place({}));
    await vi.advanceTimersByTimeAsync(PRICE_PATIENCE_MS);
    await done;
    arrive(PRICES.metaAndAssetCtxs);
    await vi.advanceTimersByTimeAsync(PRICE_PATIENCE_MS);
    expect(orders).toEqual([]);
  });
});

describe('every other order', () => {
  it('goes out as it was: a limit order on Hyperliquid needs no price from the exchange', async () => {
    const { reads, orders } = hyperliquid();
    await place({ type: 'limit', price: 99_000 });
    expect(reads.filter((type) => type in PRICES)).toEqual([]);
    expect(orders[0].action.orders).toMatchObject([{ p: '99000', t: { limit: { tif: 'Gtc' } } }]);
    expect(orders[0]).not.toHaveProperty('expiresAfter');
  });

  it('a market order elsewhere is sent without a price', async () => {
    const createOrder = vi.fn(async () => ({}));
    const fetchTicker = vi.fn();
    ccxtInstance.current = { id: 'bybit', createOrder, fetchTicker };
    await place({ symbol: 'BTC/USDT' });
    expect(createOrder).toHaveBeenCalledWith('BTC/USDT', 'market', 'buy', 0.01, undefined, {});
    expect(fetchTicker).not.toHaveBeenCalled();
  });
});
