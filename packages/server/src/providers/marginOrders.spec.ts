import { readFileSync } from 'node:fs';
import ccxt from 'ccxt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sentOnceError } from '../market/errors';
import { marginOrderCapabilities } from './marginOrders';

/**
 * Cross margin orders on ccxt (#468, #494).
 *
 * The real ccxt classes run here with only their transport replaced. Binance,
 * Bitget and KuCoin accept cross margin orders, open/all order lists, cancels
 * and own trades, always sending an explicit loan choice (including for `none`).
 * Every other exchange, isolated margin, missing marginMode, trigger orders,
 * attached take profit / stop loss and reduceOnly are refused with NOT_SUPPORTED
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

const SUPPORTED = ['binance', 'bitget', 'kucoin'] as const;
const UNSUPPORTED = ['bybit', 'okx', 'gate', 'htx', 'bingx'] as const;
const SPOT = 'BTC/USDT';
const LINEAR = 'BTC/USDT:USDT';

interface Sent {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

const EMPTY: Record<string, unknown> = {
  okx: { code: '0', data: [] },
  bitget: { code: '00000', data: { entrustedList: [], orderList: [], list: [], fills: [], orderId: '1' } },
  kucoin: { code: '200000', data: { items: [], orderId: '1' } },
  htx: { status: 'ok', data: { orders: [] }, ts: 1 },
  bybit: { retCode: 0, result: { list: [] } },
};

function exchange(id: string, defaultType: string, optionOverrides: Record<string, unknown> = {}, accountMode?: 'uta' | 'classic') {
  const ExchangeCtor = (ccxt as unknown as Record<string, new (cfg: Record<string, unknown>) => any>)[id];
  const options: Record<string, unknown> = { ...CLASSIC, defaultType, ...optionOverrides };
  if ('uta' in optionOverrides && optionOverrides.uta === undefined) delete options.uta;
  const ex = new ExchangeCtor({ ...KEYS, enableRateLimit: false, options });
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
    if (url.pathname === '/api/v3/account/settings') {
      if (accountMode === 'uta') return new Response(JSON.stringify({ code: '00000', data: {} }), { status: 200 });
      return new Response(JSON.stringify({ code: '40000', msg: 'not uta' }), { status: 400 });
    }
    if (url.pathname === '/api/ua/v2/account/mode') {
      return new Response(
        JSON.stringify({ code: '200000', data: { selfAccountMode: accountMode === 'uta' ? 'UNIFIED' : 'CLASSIC' } }),
        { status: 200 },
      );
    }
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

describe('cross margin capabilities (#494)', () => {
  it('reports cross mode and all three loan choices on Binance, Bitget and KuCoin margin only', () => {
    for (const id of SUPPORTED) {
      expect(marginOrderCapabilities(id, 'margin')).toEqual({
        margin_modes: ['cross'],
        margin_loans: ['none', 'borrow', 'repay'],
      });
      expect(marginOrderCapabilities(id, 'spot')).toEqual({ margin_modes: [], margin_loans: [] });
      expect(marginOrderCapabilities(id, 'futures')).toEqual({ margin_modes: [], margin_loans: [] });
    }
    for (const id of [...UNSUPPORTED, 'binanceusdm', 'binancecoinm', 'kucoinfutures']) {
      expect(marginOrderCapabilities(id, 'margin')).toEqual({ margin_modes: [], margin_loans: [] });
    }
  });
});

describe('cross margin orders on Binance, Bitget and KuCoin (#494)', () => {
  it('binance: sends cross margin endpoints and explicit sideEffectType for every loan choice', async () => {
    const { sent } = exchange('binance', 'margin');
    const trading = (await providerFor('binance', 'margin')).trading!;

    // Omitted loan defaults to none and sends sideEffectType explicitly.
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none', sideEffectType: 'MARGIN_BUY' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'cross', marginLoan: 'repay' });

    await trading.fetchOpenOrders(SPOT, { marginMode: 'cross' });
    await trading.fetchOpenOrders(undefined, { marginMode: 'cross' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'cross' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /sapi/v1/margin/order',
      'POST /sapi/v1/margin/order',
      'POST /sapi/v1/margin/order',
      'POST /sapi/v1/margin/order',
      'GET /sapi/v1/margin/openOrders',
      'GET /sapi/v1/margin/openOrders',
      'GET /sapi/v1/margin/allOrders',
      'DELETE /sapi/v1/margin/order',
      'GET /sapi/v1/margin/myTrades',
    ]);
    expect(sent[0]!.body).toMatchObject({ symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', sideEffectType: 'NO_SIDE_EFFECT' });
    expect(sent[0]!.body).not.toHaveProperty('isIsolated');
    expect(sent[0]!.body).not.toHaveProperty('marginLoan');
    expect(sent[1]!.body).toMatchObject({ sideEffectType: 'NO_SIDE_EFFECT' });
    expect(sent[2]!.body).toMatchObject({ sideEffectType: 'MARGIN_BUY' });
    expect(sent[3]!.body).toMatchObject({ side: 'SELL', type: 'MARKET', sideEffectType: 'AUTO_REPAY' });
    expect(sent[4]!.body).toMatchObject({ symbol: 'BTCUSDT' });
    expect(sent[5]!.body).not.toHaveProperty('symbol');
    expect(sent[6]!.body).toMatchObject({ symbol: 'BTCUSDT' });
    expect(sent[7]!.body).toMatchObject({ symbol: 'BTCUSDT', orderId: '123' });
    expect(sent[8]!.body).toMatchObject({ symbol: 'BTCUSDT' });
    for (const r of sent) expect(r.body.isIsolated).not.toBe('TRUE');
  });

  it('bitget: sends cross margin endpoints and explicit loanType for every loan choice', async () => {
    const { sent } = exchange('bitget', 'margin');
    const trading = (await providerFor('bitget', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none', loanType: 'autoLoan' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'cross', marginLoan: 'repay' });

    await trading.fetchOpenOrders(SPOT, { marginMode: 'cross' });
    await trading.fetchOpenOrders(undefined, { marginMode: 'cross' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' });
    await trading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'cross' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /api/v2/margin/crossed/place-order',
      'POST /api/v2/margin/crossed/place-order',
      'POST /api/v2/margin/crossed/place-order',
      'POST /api/v2/margin/crossed/place-order',
      'GET /api/v2/margin/crossed/open-orders',
      'GET /api/v2/margin/crossed/open-orders',
      'GET /api/v2/margin/crossed/open-orders',
      'GET /api/v2/margin/crossed/history-orders',
      'GET /api/v2/margin/crossed/open-orders',
      'GET /api/v2/margin/crossed/history-orders',
      'POST /api/v2/margin/crossed/cancel-order',
      'GET /api/v2/margin/crossed/fills',
    ]);
    expect(sent[0]!.body).toMatchObject({ symbol: 'BTCUSDT', side: 'buy', orderType: 'limit', loanType: 'normal' });
    expect(sent[0]!.body).not.toHaveProperty('marginLoan');
    expect(sent[1]!.body).toMatchObject({ loanType: 'normal' });
    expect(sent[2]!.body).toMatchObject({ loanType: 'autoLoan' });
    expect(sent[3]!.body).toMatchObject({ side: 'sell', orderType: 'market', loanType: 'autoRepay' });
    expect(sent[4]!.body).toMatchObject({ symbol: 'BTCUSDT' });
    expect(sent[5]!.body).not.toHaveProperty('symbol');
    expect(sent[7]!.body).not.toHaveProperty('productType');
    expect(sent[9]!.body).not.toHaveProperty('productType');
    expect(sent[10]!.body).toMatchObject({ symbol: 'BTCUSDT', orderId: '123' });
    expect(sent[11]!.body).toMatchObject({ symbol: 'BTCUSDT' });
    expect(sent[11]!.body).not.toHaveProperty('category');
  });

  it('bitget unified (uta: true): sends category MARGIN and symbol on open orders, history orders and fills', async () => {
    const { sent } = exchange('bitget', 'margin', { uta: true });
    const trading = (await providerFor('bitget', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' });
    await trading.fetchOpenOrders(SPOT, { marginMode: 'cross' });
    await trading.fetchOpenOrders(undefined, { marginMode: 'cross' });
    await trading.fetchOrders(SPOT, undefined, 20, { marginMode: 'cross' });
    await trading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'cross' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /api/v3/trade/place-order',
      'GET /api/v3/trade/unfilled-orders',
      'GET /api/v3/trade/unfilled-orders',
      'GET /api/v3/trade/unfilled-orders',
      'GET /api/v3/trade/history-orders',
      'GET /api/v3/trade/unfilled-orders',
      'GET /api/v3/trade/history-orders',
      'POST /api/v3/trade/cancel-order',
      'GET /api/v3/trade/fills',
    ]);
    expect(sent[0]!.body).toMatchObject({ category: 'MARGIN', symbol: 'BTCUSDT', loanType: 'autoLoan' });
    for (const r of [...sent.slice(1, 7), sent[8]!]) {
      expect(r.body.category).toBe('MARGIN');
      expect(r.body).not.toHaveProperty('type');
      expect(r.body).not.toHaveProperty('marginMode');
      expect(r.body).not.toHaveProperty('productType');
    }
    expect(sent[1]!.body).toMatchObject({ symbol: 'BTCUSDT' });
    expect(sent[2]!.body).not.toHaveProperty('symbol');
    expect(sent[4]!.body).toEqual({ category: 'MARGIN', symbol: 'BTCUSDT', limit: '20' });
    expect(sent[6]!.body).toEqual({ category: 'MARGIN' });
    expect(sent[7]!.body).toMatchObject({ symbol: 'BTCUSDT', orderId: '123' });
    expect(sent[8]!.body).toEqual({ category: 'MARGIN', symbol: 'BTCUSDT' });
  });

  it('bitget unified fills: scopes /api/v3/trade/fills to category MARGIN on explicit and auto-detected UTA so spot fills never leak', async () => {
    const mixedFills = [
      {
        execId: 'spot-1',
        orderId: 'o-spot',
        category: 'SPOT',
        symbol: 'BTCUSDT',
        orderType: 'limit',
        side: 'buy',
        execPrice: '100000',
        execQty: '0.01',
        execValue: '1000',
        tradeScope: 'taker',
        feeDetail: [{ feeCoin: 'USDT', fee: '0.1' }],
        createdTime: '1751020520000',
      },
      {
        execId: 'margin-1',
        orderId: 'o-margin',
        category: 'MARGIN',
        symbol: 'BTCUSDT',
        orderType: 'limit',
        side: 'buy',
        execPrice: '100000',
        execQty: '0.02',
        execValue: '2000',
        tradeScope: 'taker',
        feeDetail: [{ feeCoin: 'USDT', fee: '0.2' }],
        createdTime: '1751020521000',
      },
    ];

    for (const opts of [{ uta: true }, { uta: undefined }] as const) {
      const { ex, sent } = exchange('bitget', 'margin', opts, 'uta');
      const baseFetch = ex.fetchImplementation;
      ex.fetchImplementation = async (address: string, init: { method: string; body?: string }) => {
        const url = new URL(address);
        if (url.pathname === '/api/v3/trade/fills') {
          sent.push({ method: init.method, path: url.pathname, body: Object.fromEntries(url.searchParams) });
          const category = url.searchParams.get('category');
          const symbol = url.searchParams.get('symbol');
          const list = mixedFills.filter((f) => (!category || f.category === category) && (!symbol || f.symbol === symbol));
          return new Response(JSON.stringify({ code: '00000', data: { list } }), { status: 200 });
        }
        return baseFetch(address, init);
      };

      const trading = (await providerFor('bitget', 'margin')).trading!;
      const trades = (await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' })) as Array<{ id?: string }>;
      expect(trades.map((t) => t.id)).toEqual(['margin-1']);
      const fillCall = sent.find((r) => r.path === '/api/v3/trade/fills');
      expect(fillCall?.body).toEqual({ category: 'MARGIN', symbol: 'BTCUSDT' });
      expect(sent.filter((r) => r.path === '/api/v3/account/settings')).toHaveLength(opts.uta === undefined ? 1 : 0);
    }
  });

  it('bitget auto-detected unified account: probes account settings once and sends category MARGIN without symbol', async () => {
    const uta = exchange('bitget', 'margin', { uta: undefined }, 'uta');
    const utaTrading = (await providerFor('bitget', 'margin')).trading!;
    await utaTrading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' });
    expect(uta.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v3/account/settings',
      'GET /api/v3/trade/unfilled-orders',
      'GET /api/v3/trade/history-orders',
    ]);
    expect(uta.sent[1]!.body).toEqual({ category: 'MARGIN' });
    expect(uta.sent[2]!.body).toEqual({ category: 'MARGIN' });

    const classic = exchange('bitget', 'margin', { uta: undefined }, 'classic');
    const classicTrading = (await providerFor('bitget', 'margin')).trading!;
    await classicTrading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' });
    await classicTrading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });
    expect(classic.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v3/account/settings',
      'GET /api/v2/margin/crossed/open-orders',
      'GET /api/v2/margin/crossed/history-orders',
      'GET /api/v2/margin/crossed/fills',
    ]);
    expect(classic.sent[2]!.body).not.toHaveProperty('productType');
    expect(classic.sent[3]!.body).not.toHaveProperty('category');
  });

  it('kucoin: sends cross margin endpoints and explicit autoBorrow/autoRepay booleans for every loan choice', async () => {
    const { sent } = exchange('kucoin', 'margin');
    const trading = (await providerFor('kucoin', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none', autoBorrow: true, autoRepay: true });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'cross', marginLoan: 'repay' });

    await trading.fetchOpenOrders(SPOT, { marginMode: 'cross' });
    await trading.fetchOpenOrders(undefined, { marginMode: 'cross' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' });
    await trading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'cross' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /api/v3/hf/margin/order',
      'POST /api/v3/hf/margin/order',
      'POST /api/v3/hf/margin/order',
      'POST /api/v3/hf/margin/order',
      'GET /api/v3/hf/margin/orders/active',
      'GET /api/v3/hf/margin/orders/active',
      'GET /api/v3/hf/margin/orders/active',
      'GET /api/v3/hf/margin/orders/done',
      'GET /api/v3/hf/margin/orders/active',
      'GET /api/v3/hf/margin/orders/done',
      'DELETE /api/v3/hf/margin/orders/123',
      'GET /api/v3/hf/margin/fills',
    ]);
    expect(sent[0]!.body).toMatchObject({ symbol: 'BTC-USDT', side: 'buy', type: 'limit', autoBorrow: false, autoRepay: false });
    expect(sent[0]!.body).not.toHaveProperty('isIsolated');
    expect(sent[0]!.body).not.toHaveProperty('marginLoan');
    expect(sent[1]!.body).toMatchObject({ autoBorrow: false, autoRepay: false });
    expect(sent[2]!.body).toMatchObject({ autoBorrow: true, autoRepay: false });
    expect(sent[3]!.body).toMatchObject({ side: 'sell', type: 'market', autoBorrow: false, autoRepay: true });
    expect(sent[4]!.body).toMatchObject({ symbol: 'BTC-USDT', tradeType: 'MARGIN_TRADE' });
    expect(sent[5]!.body).toMatchObject({ tradeType: 'MARGIN_TRADE' });
    expect(sent[5]!.body).not.toHaveProperty('symbol');
    expect(sent[6]!.body).toMatchObject({ symbol: 'BTC-USDT', tradeType: 'MARGIN_TRADE' });
    expect(sent[7]!.body).toMatchObject({ symbol: 'BTC-USDT', tradeType: 'MARGIN_TRADE' });
    expect(sent[10]!.body).toMatchObject({ symbol: 'BTC-USDT' });
    expect(sent[11]!.body).toMatchObject({ symbol: 'BTC-USDT', tradeType: 'MARGIN_TRADE' });
  });

  it('kucoin unified (uta: true): trades with a symbol and returns a clear BAD_REQUEST when listing without a symbol', async () => {
    const { sent } = exchange('kucoin', 'margin', { uta: true });
    const trading = (await providerFor('kucoin', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' });
    await trading.fetchOpenOrders(SPOT, { marginMode: 'cross' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'cross' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /api/ua/v1/unified/order/place',
      'GET /api/ua/v1/unified/order/open-list',
      'GET /api/ua/v1/unified/order/open-list',
      'GET /api/ua/v1/unified/order/history',
      'POST /api/ua/v1/unified/order/cancel',
      'GET /api/ua/v1/unified/order/execution',
    ]);
    expect(sent[0]!.body).toMatchObject({ symbol: 'BTC-USDT', tradeType: 'MARGIN', autoBorrow: true, autoRepay: false });

    const before = sent.length;
    await expect(trading.fetchOpenOrders(undefined, { marginMode: 'cross' })).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST', message: expect.stringContaining('KuCoin unified accounts require a symbol') },
    });
    await expect(trading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' })).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST', message: expect.stringContaining('KuCoin unified accounts require a symbol') },
    });
    expect(sent).toHaveLength(before);
  });

  it('kucoin auto-detected unified account: returns a clear BAD_REQUEST when listing without a symbol', async () => {
    const { sent } = exchange('kucoin', 'margin', { uta: undefined }, 'uta');
    const trading = (await providerFor('kucoin', 'margin')).trading!;

    await expect(trading.fetchOpenOrders(undefined, { marginMode: 'cross' })).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST', message: expect.stringContaining('KuCoin unified accounts require a symbol') },
    });
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/ua/v2/account/mode']);
  });

  it('applies cross margin rules when only the ccxt instance defaultType is margin', async () => {
    const { sent } = exchange('binance', 'margin');
    const trading = (await providerFor('binance')).trading!;
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe('/sapi/v1/margin/order');
    expect(sent[0]!.body).toMatchObject({ sideEffectType: 'NO_SIDE_EFFECT' });
  });
});

describe('refused margin order operations send nothing (#468, #494)', () => {
  it.each(UNSUPPORTED)('%s: refuses placing, listing, canceling and own trades even with marginMode cross', async (id) => {
    const { sent } = exchange(id, 'margin');
    // Omit marketType from config so the real ccxt instance (options.defaultType === 'margin') is exercised.
    const inst = await providerFor(id);
    const trading = inst.trading!;

    const placeErr = await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(sentOnceError(placeErr, 'orders.place').body).toMatchObject({
      code: 'NOT_SUPPORTED',
      retryable: false,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(placeErr, 'orders.place').body.outcome).toBeUndefined();

    await expect(trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'cross' })).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });
    await expect(trading.fetchOpenOrders(SPOT, { marginMode: 'cross' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(trading.fetchOpenOrders(undefined, { marginMode: 'cross' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' })).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('margin trades') },
    });
    await expect(trading.cancelOrder('123', SPOT, { marginMode: 'cross' })).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });

    expect(sent).toEqual([]);
    expect(await inst.nativeOrders!(SPOT)).toEqual({ trigger_orders: false, attached_tp_sl: false });
  });

  it.each(['bybit', 'binanceusdm', 'kucoinfutures'] as const)(
    '%s: refuses unsupported exchange before creating a ccxt instance when config marketType is margin',
    async (id) => {
      const inst = await providerFor(id, 'margin');
      const trading = inst.trading!;
      await expect(trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross' })).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
      await expect(trading.fetchOpenOrders(SPOT, { marginMode: 'cross' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.cancelOrder('123', SPOT, { marginMode: 'cross' })).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
      expect(getCCXTInstance).not.toHaveBeenCalled();
    },
  );

  it.each(SUPPORTED)('%s: refuses isolated margin and missing marginMode before creating a ccxt instance', async (id) => {
    const { sent } = exchange(id, 'margin');
    const inst = await providerFor(id, 'margin');
    const trading = inst.trading!;

    for (const badParams of [undefined, {}, { marginMode: 'isolated' }]) {
      await expect(trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, badParams)).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
      await expect(trading.fetchOpenOrders(SPOT, badParams)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.fetchOrders(SPOT, undefined, undefined, badParams)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.fetchMyTrades(SPOT, undefined, undefined, badParams)).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.cancelOrder('123', SPOT, badParams)).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
    }

    expect(await inst.nativeOrders!(SPOT)).toEqual({ trigger_orders: false, attached_tp_sl: false });
    expect(getCCXTInstance).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it.each(SUPPORTED)('%s: refuses trigger orders, attached TP/SL, reduceOnly and unknown loan on cross margin before anything is sent', async (id) => {
    const { sent } = exchange(id, 'margin');
    const trading = (await providerFor(id, 'margin')).trading!;

    const forbidden: Record<string, unknown>[] = [
      { marginMode: 'cross', reduceOnly: true },
      { marginMode: 'cross', stopLossPrice: 95_000 },
      { marginMode: 'cross', takeProfitPrice: 110_000 },
      { marginMode: 'cross', triggerPrice: 95_000 },
      { marginMode: 'cross', stopPrice: 95_000 },
      { marginMode: 'cross', takeProfit: { triggerPrice: 110_000 } },
      { marginMode: 'cross', stopLoss: { triggerPrice: 95_000 } },
      { marginMode: 'cross', marginLoan: 'autoLoanAndRepay' },
    ];
    for (const params of forbidden) {
      const err = await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, params).then(
        () => null,
        (e: unknown) => e,
      );
      expect(sentOnceError(err, 'orders.place').body).toMatchObject({
        code: 'NOT_SUPPORTED',
        retryable: false,
        message: expect.stringContaining('was not sent'),
      });
      expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    }

    expect(getCCXTInstance).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it.each(['margin', 'MARGIN', ' margin '])('recognizes config marketType %j before creating a ccxt instance', async (marketType) => {
    const inst = await providerFor('binance', marketType);
    await expect(inst.trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated' })).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });
    expect(await inst.nativeOrders!(SPOT)).toEqual({ trigger_orders: false, attached_tp_sl: false });
    expect(getCCXTInstance).not.toHaveBeenCalled();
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
