import { readFileSync } from 'node:fs';
import ccxt from 'ccxt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sentOnceError } from '../market/errors';

/**
 * Margin orders on ccxt (#468).
 *
 * The real ccxt classes run here with only their transport replaced. Without
 * `marginMode` (`cross` or `isolated`) and venue-specific borrow fields, ccxt
 * ignores `options.defaultType = 'margin'` and sends margin orders, open-order
 * reads and cancels to the spot account (or linear futures when listing open
 * orders without a symbol). Until the contract and order form expose those
 * choices, ccxt must refuse every margin order operation with NOT_SUPPORTED
 * before anything leaves the server.
 */

const ccxtInstance = { current: null as unknown };
const getCCXTInstance = vi.fn(async () => ccxtInstance.current);
vi.mock('../services/ccxtCache', () => ({ getCCXTInstance }));

const { ccxtProviderFactory } = await import('./ccxtProvider');

const MARKETS: Record<string, unknown[]> = JSON.parse(
  readFileSync(new URL('../testing/ccxtMarkets.json', import.meta.url), 'utf8'),
);
const CURRENCIES = Object.fromEntries(
  ['BTC', 'USDT', 'USD', 'USDC'].map((code) => [code, { id: code, code, precision: 1e-8 }]),
);
const KEYS = { apiKey: 'test', secret: 'dGVzdA==', password: 'test', uid: '1' };
const CLASSIC = {
  enableUnifiedMargin: false,
  enableUnifiedAccount: true,
  unifiedMarginStatus: 6,
  uta: false,
  unifiedAccount: false,
  isUnifiedAccount: true,
  builderFee: false,
  refSet: true,
};

const VENUES = ['binance', 'bybit', 'okx', 'bitget', 'gate', 'kucoin', 'htx', 'bingx'] as const;
const SPOT = 'BTC/USDT';
const LINEAR = 'BTC/USDT:USDT';

interface Sent {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

const EMPTY: Record<string, unknown> = {
  okx: { code: '0', data: [] },
  bitget: { code: '00000', data: { entrustedList: [], orderList: [] } },
  kucoin: { code: '200000', data: { items: [] } },
  htx: { status: 'ok', data: { orders: [] }, ts: 1 },
  bybit: { retCode: 0, result: { list: [] } },
};

function exchange(id: string, defaultType: string) {
  const ExchangeCtor = (ccxt as unknown as Record<string, new (cfg: Record<string, unknown>) => any>)[id];
  const ex = new ExchangeCtor({ ...KEYS, enableRateLimit: false, options: { ...CLASSIC, defaultType } });
  ex.setMarkets(structuredClone(MARKETS[id]), structuredClone(CURRENCIES));
  const sent: Sent[] = [];
  ex.AbortError ??= class extends Error {};
  ex.FetchError ??= class extends Error {};
  ex.fetchImplementationLoading = Promise.resolve();
  ex.fetchImplementation = async (address: string, init: { method: string; body?: string }) => {
    const url = new URL(address);
    const body: Record<string, unknown> = Object.fromEntries(url.searchParams);
    if (init.body?.startsWith('{') || init.body?.startsWith('[')) {
      Object.assign(body, [JSON.parse(init.body)].flat()[0]);
    } else if (init.body) {
      Object.assign(body, Object.fromEntries(new URLSearchParams(init.body)));
    }
    sent.push({ method: init.method, path: url.pathname, body });
    if (url.pathname === '/v1/account/accounts') {
      return new Response(
        JSON.stringify({
          status: 'ok',
          data: [
            { id: 77, type: 'spot', subtype: '', state: 'working' },
            { id: 88, type: 'super-margin', subtype: '', state: 'working' },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify(EMPTY[id] ?? []), { status: 200 });
  };
  ccxtInstance.current = ex;
  return { ex, sent };
}

const providerFor = (exchangeId: string, marketType?: string) =>
  ccxtProviderFactory.create({ exchangeId, ...(marketType ? { marketType } : {}) });

beforeEach(() => {
  getCCXTInstance.mockClear();
});

describe('margin order operations are refused on ccxt before anything is sent (#468)', () => {
  it.each(VENUES)('%s: refuses placing, listing and canceling when defaultType is margin', async (id) => {
    const { sent } = exchange(id, 'margin');
    // Omit marketType from config so the real ccxt instance (options.defaultType === 'margin') is exercised.
    const inst = await providerFor(id);
    const trading = inst.trading!;

    const placeErr = await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000).then(
      () => null,
      (e: unknown) => e,
    );
    expect(sentOnceError(placeErr, 'orders.place').body).toMatchObject({
      code: 'NOT_SUPPORTED',
      retryable: false,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(placeErr, 'orders.place').body.outcome).toBeUndefined();

    await expect(trading.createOrder(SPOT, 'market', 'sell', 0.01)).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });
    await expect(trading.fetchOpenOrders(SPOT)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(trading.fetchOpenOrders()).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(trading.fetchOrders(SPOT)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(trading.fetchMyTrades(SPOT)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('margin trades') } });
    await expect(trading.cancelOrder('123', SPOT)).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });

    // No order, open-orders read, cancel or preflight account lookup ever left the server.
    expect(sent).toEqual([]);
    expect(await inst.nativeOrders!(SPOT)).toEqual({ trigger_orders: false, attached_tp_sl: false });
  });

  it.each(['margin', 'MARGIN', ' margin '])('refuses config marketType %j before even creating a ccxt instance', async (marketType) => {
    const { sent } = exchange('binance', 'margin');
    const inst = await providerFor('binance', marketType);
    const trading = inst.trading!;

    await expect(trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000)).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });
    await expect(trading.fetchOpenOrders(SPOT)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(trading.fetchOrders(SPOT)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(trading.fetchMyTrades(SPOT)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('margin trades') } });
    await expect(trading.cancelOrder('123', SPOT)).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });
    expect(await inst.nativeOrders!(SPOT)).toEqual({ trigger_orders: false, attached_tp_sl: false });

    expect(getCCXTInstance).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('keeps spot and futures orders working as before', async () => {
    const spot = exchange('binance', 'spot');
    const spotTrading = (await providerFor('binance', 'spot')).trading!;
    await spotTrading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000);
    await spotTrading.fetchOpenOrders(SPOT);
    await spotTrading.cancelOrder('123', SPOT);
    expect(spot.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /api/v3/order',
      'GET /api/v3/openOrders',
      'DELETE /api/v3/order',
    ]);

    const fut = exchange('binance', 'future');
    const futTrading = (await providerFor('binance', 'futures')).trading!;
    await futTrading.createOrder(LINEAR, 'limit', 'buy', 0.01, 100_000);
    await futTrading.fetchOpenOrders(LINEAR);
    await futTrading.cancelOrder('123', LINEAR);
    expect(fut.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /fapi/v1/order',
      'GET /fapi/v1/openOrders',
      'GET /fapi/v1/openAlgoOrders',
      'DELETE /fapi/v1/order',
    ]);
  });

  it('keeps margin wallet balance reads working where ccxt routes them to margin', async () => {
    const { sent } = exchange('binance', 'margin');
    const inst = await providerFor('binance', 'margin');
    await inst.fetchBalance();
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /sapi/v1/margin/account']);
  });
});
