import { readFileSync } from 'node:fs';
import ccxt from 'ccxt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractError, sentOnceError } from '../market/errors';
import { marginOrderCapabilities, runMarginPlace } from './marginOrders';

/**
 * Cross margin orders on ccxt (#468, #494, #496).
 *
 * The real ccxt classes run here with only their transport replaced. Binance,
 * Bitget, KuCoin, Bybit, OKX and Gate accept cross margin orders, open/all
 * order lists, cancels and own trades, always sending an explicit loan choice
 * (including for `none`). Bybit, OKX and Gate read account settings before
 * placing an order, refuse any mismatch naming the exchange site setting, never
 * mutate account settings, and OKX checks free balance for `loan: "none"` on
 * accounts that auto-borrow. Every other exchange, isolated margin, missing
 * marginMode, trigger orders, attached take profit / stop loss and reduceOnly
 * are refused with NOT_SUPPORTED before anything leaves the server.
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

const SUPPORTED_ALL_LOANS = ['binance', 'bitget', 'kucoin', 'gate'] as const;
const SUPPORTED_NO_REPAY = ['bybit', 'okx'] as const;
const SUPPORTED = [...SUPPORTED_ALL_LOANS, ...SUPPORTED_NO_REPAY] as const;
const UNSUPPORTED = ['htx', 'bingx'] as const;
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

function exchange(id: string, defaultType: string, optionOverrides: Record<string, unknown> = {}, accountMode?: 'uta' | 'classic' | 'down') {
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
      if (accountMode === 'down') throw new ccxt.RequestTimeout('account mode timed out');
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

describe('margin order capabilities (#494, #496, #497)', () => {
  it('reports cross and isolated modes and supported loan choices per exchange on margin only', () => {
    for (const id of ['binance', 'bitget', 'kucoin'] as const) {
      expect(marginOrderCapabilities(id, 'margin')).toEqual({
        margin_modes: ['cross', 'isolated'],
        margin_loans: ['none', 'borrow', 'repay'],
      });
      expect(marginOrderCapabilities(id, 'spot')).toEqual({ margin_modes: [], margin_loans: [] });
      expect(marginOrderCapabilities(id, 'futures')).toEqual({ margin_modes: [], margin_loans: [] });
    }
    for (const id of ['gate', 'gateio'] as const) {
      expect(marginOrderCapabilities(id, 'margin')).toEqual({
        margin_modes: ['cross'],
        margin_loans: ['none', 'borrow', 'repay'],
      });
      expect(marginOrderCapabilities(id, 'spot')).toEqual({ margin_modes: [], margin_loans: [] });
      expect(marginOrderCapabilities(id, 'futures')).toEqual({ margin_modes: [], margin_loans: [] });
    }
    for (const id of SUPPORTED_NO_REPAY) {
      expect(marginOrderCapabilities(id, 'margin')).toEqual({
        margin_modes: ['cross'],
        margin_loans: ['none', 'borrow'],
      });
      expect(marginOrderCapabilities(id, 'spot')).toEqual({ margin_modes: [], margin_loans: [] });
      expect(marginOrderCapabilities(id, 'futures')).toEqual({ margin_modes: [], margin_loans: [] });
    }
    for (const id of [...UNSUPPORTED, 'binanceusdm', 'binancecoinm', 'kucoinfutures', 'okxus']) {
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
      'POST /api/ua/v2/unified/order/place',
      'GET /api/ua/v2/unified/order/open-list',
      'GET /api/ua/v2/unified/order/open-list',
      'GET /api/ua/v2/unified/order/history',
      'POST /api/ua/v2/unified/order/cancel',
      'GET /api/ua/v2/unified/order/execution',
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

describe('isolated margin orders on Binance, Bitget and KuCoin (#497)', () => {
  it('binance: sends isIsolated: true and explicit sideEffectType, and refuses symbol-less isolated reads', async () => {
    const { sent } = exchange('binance', 'margin');
    const trading = (await providerFor('binance', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated', marginLoan: 'borrow' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'isolated', marginLoan: 'repay' });
    await trading.fetchOpenOrders(SPOT, { marginMode: 'isolated' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'isolated' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'isolated' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'isolated' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /sapi/v1/margin/order',
      'POST /sapi/v1/margin/order',
      'POST /sapi/v1/margin/order',
      'GET /sapi/v1/margin/openOrders',
      'GET /sapi/v1/margin/allOrders',
      'DELETE /sapi/v1/margin/order',
      'GET /sapi/v1/margin/myTrades',
    ]);
    for (const r of sent) expect(r.body.isIsolated).toBe('true');
    expect(sent[0]!.body).toMatchObject({ symbol: 'BTCUSDT', sideEffectType: 'NO_SIDE_EFFECT' });
    expect(sent[1]!.body).toMatchObject({ symbol: 'BTCUSDT', sideEffectType: 'MARGIN_BUY' });
    expect(sent[2]!.body).toMatchObject({ symbol: 'BTCUSDT', side: 'SELL', type: 'MARKET', sideEffectType: 'AUTO_REPAY' });
    expect(sent[5]!.body).toMatchObject({ symbol: 'BTCUSDT', orderId: '123' });

    const before = sent.length;
    await expect(trading.fetchOpenOrders(undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    await expect(trading.fetchOrders(undefined, undefined, undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    await expect(trading.fetchMyTrades(undefined, undefined, undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    expect(sent).toHaveLength(before);
  });

  it('bitget classic: sends isolated margin endpoints and explicit loanType, and refuses symbol-less isolated fills', async () => {
    const { sent } = exchange('bitget', 'margin');
    const trading = (await providerFor('bitget', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated', marginLoan: 'borrow' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'isolated', marginLoan: 'repay' });
    await trading.fetchOpenOrders(SPOT, { marginMode: 'isolated' });
    await trading.fetchOpenOrders(undefined, { marginMode: 'isolated' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'isolated' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'isolated' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'isolated' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /api/v2/margin/isolated/place-order',
      'POST /api/v2/margin/isolated/place-order',
      'POST /api/v2/margin/isolated/place-order',
      'GET /api/v2/margin/isolated/open-orders',
      'GET /api/v2/margin/isolated/open-orders',
      'GET /api/v2/margin/isolated/open-orders',
      'GET /api/v2/margin/isolated/history-orders',
      'POST /api/v2/margin/isolated/cancel-order',
      'GET /api/v2/margin/isolated/fills',
    ]);
    expect(sent[0]!.body).toMatchObject({ symbol: 'BTCUSDT', loanType: 'normal' });
    expect(sent[1]!.body).toMatchObject({ symbol: 'BTCUSDT', loanType: 'autoLoan' });
    expect(sent[2]!.body).toMatchObject({ symbol: 'BTCUSDT', side: 'sell', orderType: 'market', loanType: 'autoRepay' });
    expect(sent[7]!.body).toMatchObject({ symbol: 'BTCUSDT', orderId: '123' });
    expect(sent[8]!.body).toMatchObject({ symbol: 'BTCUSDT' });

    const before = sent.length;
    await expect(trading.fetchMyTrades(undefined, undefined, undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    expect(sent).toHaveLength(before);
  });

  it('bitget unified (explicit and auto-detected): refuses isolated orders, lists, cancels and trades with NOT_SUPPORTED', async () => {
    for (const opts of [{ uta: true }, { uta: undefined }] as const) {
      const { sent } = exchange('bitget', 'margin', opts, 'uta');
      const trading = (await providerFor('bitget', 'margin')).trading!;

      await expect(trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated' })).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
      await expect(trading.fetchOpenOrders(SPOT, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.cancelOrder('123', SPOT, { marginMode: 'isolated' })).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
      await expect(trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      expect(sent.filter((r) => r.path !== '/api/v3/account/settings')).toEqual([]);
    }
  });

  it('bitget isolated placement: turns account-mode probe network errors into retryable pre-dispatch errors', async () => {
    const { ex, sent } = exchange('bitget', 'margin', { uta: undefined });
    ex.fetchImplementation = async (address: string, init: { method: string; body?: string }) => {
      const url = new URL(address);
      sent.push({ method: init.method, path: url.pathname, body: {} });
      if (url.pathname === '/api/v3/account/settings') {
        throw new ccxt.NetworkError('connection reset');
      }
      return new Response(JSON.stringify({ code: '00000', data: {} }), { status: 200 });
    };
    const trading = (await providerFor('bitget', 'margin')).trading!;
    const caught = await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(sent.filter((r) => r.path !== '/api/v3/account/settings')).toEqual([]);
    expect(ex.options.uta).toBeUndefined();
    const mapped = sentOnceError(caught, 'orders.place');
    expect(mapped.body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringContaining('The order was not sent.'),
    });
    expect(mapped.body.outcome).toBeUndefined();
  });

  it('kucoin classic: sends isIsolated: true and MARGIN_ISOLATED_TRADE for isolated orders, lists, cancels and fills', async () => {
    const { sent } = exchange('kucoin', 'margin');
    const trading = (await providerFor('kucoin', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated', marginLoan: 'borrow' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'isolated', marginLoan: 'repay' });
    await trading.fetchOpenOrders(SPOT, { marginMode: 'isolated' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'isolated' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'isolated' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'isolated' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /api/v3/hf/margin/order',
      'POST /api/v3/hf/margin/order',
      'POST /api/v3/hf/margin/order',
      'GET /api/v3/hf/margin/orders/active',
      'GET /api/v3/hf/margin/orders/active',
      'GET /api/v3/hf/margin/orders/done',
      'DELETE /api/v3/hf/margin/orders/123',
      'GET /api/v3/hf/margin/fills',
    ]);
    expect(sent[0]!.body).toMatchObject({ symbol: 'BTC-USDT', isIsolated: true, autoBorrow: false, autoRepay: false });
    expect(sent[1]!.body).toMatchObject({ symbol: 'BTC-USDT', isIsolated: true, autoBorrow: true, autoRepay: false });
    expect(sent[2]!.body).toMatchObject({ symbol: 'BTC-USDT', isIsolated: true, autoBorrow: false, autoRepay: true });
    expect(sent[3]!.body).toMatchObject({ symbol: 'BTC-USDT', tradeType: 'MARGIN_ISOLATED_TRADE' });
    expect(sent[5]!.body).toMatchObject({ symbol: 'BTC-USDT', tradeType: 'MARGIN_ISOLATED_TRADE' });
    expect(sent[7]!.body).toMatchObject({ symbol: 'BTC-USDT', tradeType: 'MARGIN_ISOLATED_TRADE' });

    const before = sent.length;
    await expect(trading.fetchMyTrades(undefined, undefined, undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    expect(sent).toHaveLength(before);
  });

  it('kucoin unified (explicit and auto-detected): refuses isolated orders, lists, cancels and trades with NOT_SUPPORTED', async () => {
    for (const opts of [{ uta: true }, { uta: undefined }] as const) {
      const { sent } = exchange('kucoin', 'margin', opts, 'uta');
      const trading = (await providerFor('kucoin', 'margin')).trading!;

      await expect(trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated' })).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
      await expect(trading.fetchOpenOrders(SPOT, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(trading.cancelOrder('123', SPOT, { marginMode: 'isolated' })).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
      await expect(trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'isolated' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      expect(sent.filter((r) => r.path !== '/api/ua/v2/account/mode')).toEqual([]);
    }
  });
});

describe('KuCoin account mode probe before an isolated order (#497)', () => {
  it('a timeout on the probe says that the order was not sent', async () => {
    const { sent } = exchange('kucoin', 'margin', { uta: undefined }, 'down');
    const trading = (await providerFor('kucoin', 'margin')).trading!;

    const err = await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'isolated' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(sentOnceError(err, 'orders.place').body).toMatchObject({ retryable: true, message: expect.stringContaining('was not sent') });
    expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    expect(sent.filter((r) => r.path !== '/api/ua/v2/account/mode')).toEqual([]);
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

  it.each(['htx', 'binanceusdm', 'kucoinfutures'] as const)(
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

  it.each(SUPPORTED)('%s: refuses missing or invalid marginMode before creating a ccxt instance', async (id) => {
    const { sent } = exchange(id, 'margin');
    const inst = await providerFor(id, 'margin');
    const trading = inst.trading!;

    for (const badParams of [undefined, {}, { marginMode: 'spot' }]) {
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

  it.each(SUPPORTED)('%s: refuses trigger orders, attached TP/SL, reduceOnly and unknown loan on cross and isolated margin before anything is sent', async (id) => {
    const { sent } = exchange(id, 'margin');
    const trading = (await providerFor(id, 'margin')).trading!;

    const forbidden: Record<string, unknown>[] = [];
    for (const marginMode of ['cross', 'isolated'] as const) {
      forbidden.push(
        { marginMode, reduceOnly: true },
        { marginMode, stopLossPrice: 95_000 },
        { marginMode, takeProfitPrice: 110_000 },
        { marginMode, triggerPrice: 95_000 },
        { marginMode, stopPrice: 95_000 },
        { marginMode, takeProfit: { triggerPrice: 110_000 } },
        { marginMode, stopLoss: { triggerPrice: 95_000 } },
        { marginMode, marginLoan: 'autoLoanAndRepay' },
      );
    }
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
    await expect(inst.trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {})).rejects.toMatchObject({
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

function withTransport(
  id: 'bybit' | 'okx' | 'gate',
  handler: (url: URL, init: { method: string; body?: string }, body: Record<string, unknown>) => Response | Promise<Response>,
  optionOverrides: Record<string, unknown> = {},
) {
  const { ex, sent } = exchange(id, 'margin', optionOverrides);
  ex.fetchImplementation = async (address: string, init: { method: string; body?: string }) => {
    const url = new URL(address);
    const body: Record<string, unknown> = Object.fromEntries(url.searchParams);
    if (init.body?.startsWith('{') || init.body?.startsWith('[')) {
      Object.assign(body, [JSON.parse(init.body)].flat()[0]);
    } else if (init.body) {
      Object.assign(body, Object.fromEntries(new URLSearchParams(init.body)));
    }
    sent.push({ method: init.method, path: url.pathname, body });
    return handler(url, init, body);
  };
  return { ex, sent };
}

const SETTING_WRITE_PATHS = new Set([
  'POST /v5/account/set-margin-mode',
  'POST /v5/spot-margin-trade/switch-mode',
  'POST /v5/spot-margin-trade/set-leverage',
  'POST /v5/spot-margin-trade/set-auto-repay-mode',
  'POST /api/v5/account/set-auto-loan',
  'POST /api/v5/account/set-account-level',
  'POST /api/v5/account/set-auto-repay',
  'PUT /api/v4/unified/unified_mode',
]);

function expectNoSettingWrites(sent: Sent[]) {
  for (const r of sent) {
    expect(SETTING_WRITE_PATHS.has(`${r.method} ${r.path}`)).toBe(false);
  }
}

describe('cross margin orders on Bybit (#496)', () => {
  function mockBybit(cfg: {
    unifiedMarginStatus?: number;
    marginMode?: string;
    spotMarginMode?: string;
    accountInfoError?: Error;
    spotStateError?: Error;
    accountInfoResult?: Record<string, unknown> | null;
    spotStateResult?: Record<string, unknown> | null;
  }) {
    return withTransport('bybit', (url, init) => {
      if (url.pathname === '/v5/account/info') {
        if (cfg.accountInfoError) throw cfg.accountInfoError;
        const result =
          cfg.accountInfoResult !== undefined
            ? cfg.accountInfoResult
            : {
                unifiedMarginStatus: cfg.unifiedMarginStatus ?? 6,
                marginMode: cfg.marginMode ?? 'REGULAR_MARGIN',
              };
        return new Response(JSON.stringify({ retCode: 0, retMsg: 'OK', result }), { status: 200 });
      }
      if (url.pathname === '/v5/spot-margin-trade/state') {
        if (cfg.spotStateError) throw cfg.spotStateError;
        const result =
          cfg.spotStateResult !== undefined
            ? cfg.spotStateResult
            : { spotMarginMode: cfg.spotMarginMode ?? '1', effectiveLeverage: '5' };
        return new Response(JSON.stringify({ retCode: 0, retMsg: 'OK', result }), { status: 200 });
      }
      if (init.method === 'POST' && url.pathname === '/v5/order/create') {
        return new Response(JSON.stringify({ retCode: 0, retMsg: 'OK', result: { orderId: 'bybit-1' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ retCode: 0, retMsg: 'OK', result: { list: [], orderId: 'bybit-1' } }), { status: 200 });
    });
  }

  it('reads account settings and sends category spot with explicit isLeverage for none and borrow, plus clean list/cancel/trades', async () => {
    const { sent } = mockBybit({ unifiedMarginStatus: 6, marginMode: 'REGULAR_MARGIN', spotMarginMode: '1' });
    const trading = (await providerFor('bybit', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none', isLeverage: 1 });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'cross', marginLoan: 'borrow' });

    await trading.fetchOpenOrders(SPOT, { marginMode: 'cross' });
    await trading.fetchOpenOrders(undefined, { marginMode: 'cross' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' });
    await trading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'cross' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /v5/account/info',
      'POST /v5/order/create',
      'GET /v5/account/info',
      'POST /v5/order/create',
      'GET /v5/account/info',
      'GET /v5/spot-margin-trade/state',
      'POST /v5/order/create',
      'GET /v5/account/info',
      'GET /v5/spot-margin-trade/state',
      'POST /v5/order/create',
      'GET /v5/order/realtime',
      'GET /v5/order/realtime',
      'GET /v5/order/realtime',
      'GET /v5/order/history',
      'GET /v5/order/realtime',
      'GET /v5/order/history',
      'POST /v5/order/cancel',
      'GET /v5/execution/list',
    ]);
    expect(sent[1]!.body).toMatchObject({ category: 'spot', symbol: 'BTCUSDT', side: 'Buy', orderType: 'Limit', isLeverage: 0 });
    expect(sent[3]!.body).toMatchObject({ category: 'spot', isLeverage: 0 });
    expect(sent[6]!.body).toMatchObject({ category: 'spot', isLeverage: 1 });
    expect(sent[9]!.body).toMatchObject({ category: 'spot', side: 'Sell', orderType: 'Market', isLeverage: 1 });
    for (const r of sent) {
      expect(r.body).not.toHaveProperty('marginMode');
      expect(r.body).not.toHaveProperty('marginLoan');
    }
    for (const r of sent.slice(10)) {
      expect(r.body.category).toBe('spot');
    }
    expectNoSettingWrites(sent);
  });

  it('allows loan: none even when Spot Margin Trading is off (isLeverage: 0 is a spot order) and allows PORTFOLIO_MARGIN UTA', async () => {
    const off = mockBybit({ unifiedMarginStatus: 5, marginMode: 'PORTFOLIO_MARGIN', spotMarginMode: '0' });
    const trading = (await providerFor('bybit', 'margin')).trading!;
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    expect(off.sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v5/account/info', 'POST /v5/order/create']);
    expect(off.sent[1]!.body).toMatchObject({ category: 'spot', isLeverage: 0 });
    expectNoSettingWrites(off.sent);
  });

  it('refuses loan: repay before creating a ccxt instance', async () => {
    const trading = (await providerFor('bybit', 'margin')).trading!;
    const err = await trading
      .createOrder(SPOT, 'limit', 'sell', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'repay' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(err, 'orders.place').body).toMatchObject({
      code: 'NOT_SUPPORTED',
      retryable: false,
      message: expect.stringMatching(/does not support margin loan "repay".*was not sent/i),
    });
    expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    expect(getCCXTInstance).not.toHaveBeenCalled();
  });

  it('refuses Classic accounts (unifiedMarginStatus < 3) naming Unified Trading Account and sends no order', async () => {
    const { sent } = mockBybit({ unifiedMarginStatus: 1, marginMode: 'REGULAR_MARGIN' });
    const trading = (await providerFor('bybit', 'margin')).trading!;
    const err = await trading
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(err, 'orders.place').body).toMatchObject({
      code: 'NOT_SUPPORTED',
      retryable: false,
      message: expect.stringMatching(/Unified Trading Account.*was not sent/i),
    });
    expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v5/account/info']);
    expectNoSettingWrites(sent);
  });

  it('refuses ISOLATED_MARGIN accounts for both none and borrow, naming Margin Mode and sending no order', async () => {
    const { sent } = mockBybit({ unifiedMarginStatus: 6, marginMode: 'ISOLATED_MARGIN', spotMarginMode: '1' });
    const trading = (await providerFor('bybit', 'margin')).trading!;
    for (const marginLoan of ['none', 'borrow'] as const) {
      const err = await trading
        .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan })
        .then(() => null, (e: unknown) => e);
      expect(sentOnceError(err, 'orders.place').body).toMatchObject({
        code: 'NOT_SUPPORTED',
        retryable: false,
        message: expect.stringMatching(/Margin Mode.*REGULAR_MARGIN.*was not sent/i),
      });
      expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    }
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v5/account/info', 'GET /v5/account/info']);
    expectNoSettingWrites(sent);
  });

  it('refuses loan: borrow when spotMarginMode is off, naming Spot Margin Trading and sending no order', async () => {
    const { sent } = mockBybit({ unifiedMarginStatus: 6, marginMode: 'REGULAR_MARGIN', spotMarginMode: '0' });
    const trading = (await providerFor('bybit', 'margin')).trading!;
    const err = await trading
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(err, 'orders.place').body).toMatchObject({
      code: 'NOT_SUPPORTED',
      retryable: false,
      message: expect.stringMatching(/Spot Margin Trading.*spotMarginMode.*was not sent/i),
    });
    expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /v5/account/info',
      'GET /v5/spot-margin-trade/state',
    ]);
    expectNoSettingWrites(sent);
  });

  it('refuses cleanly without outcome: unknown when account settings fail to load or credentials are denied', async () => {
    const net = mockBybit({ accountInfoError: new ccxt.RequestTimeout('timeout') });
    const netErr = await (await providerFor('bybit', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(netErr, 'orders.place').body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(netErr, 'orders.place').body.outcome).toBeUndefined();
    expect(net.sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v5/account/info']);

    const auth = mockBybit({ accountInfoError: new ccxt.AuthenticationError('bad key') });
    const authErr = await (await providerFor('bybit', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(authErr, 'orders.place').body).toMatchObject({
      code: 'EXCHANGE_ACCESS_DENIED',
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(authErr, 'orders.place').body.outcome).toBeUndefined();
    expect(auth.sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v5/account/info']);

    const badState = mockBybit({ unifiedMarginStatus: 6, marginMode: 'REGULAR_MARGIN', spotStateResult: {} });
    const stateErr = await (await providerFor('bybit', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(stateErr, 'orders.place').body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(stateErr, 'orders.place').body.outcome).toBeUndefined();
    expect(badState.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /v5/account/info',
      'GET /v5/spot-margin-trade/state',
    ]);

    const nullStatus = mockBybit({ accountInfoResult: { unifiedMarginStatus: null, marginMode: 'REGULAR_MARGIN' } });
    const nullErr = await (await providerFor('bybit', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(nullErr, 'orders.place').body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(nullErr, 'orders.place').body.outcome).toBeUndefined();
    expect(nullStatus.sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v5/account/info']);

    // Bybit does not support loan: repay, so reduceOnly refusal must not suggest it.
    const roErr = await (await providerFor('bybit', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'sell', 0.01, 100_000, { marginMode: 'cross', reduceOnly: true })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(roErr, 'orders.place').body).toMatchObject({
      code: 'NOT_SUPPORTED',
      message: expect.not.stringContaining('loan: "repay"'),
    });
  });
});

describe('cross margin orders on OKX (#496)', () => {
  interface OkxBalanceDetail {
    ccy: string;
    availBal?: string;
    cashBal?: string;
    frozenBal?: string;
  }

  function mockOkx(cfg: {
    acctLv?: string;
    autoLoan?: boolean;
    enableSpotBorrow?: boolean;
    details?: OkxBalanceDetail[];
    ticker?: { askPx?: string; last?: string } | null;
    configError?: Error;
    balanceError?: Error;
    tickerError?: Error;
    rawConfigData?: unknown[];
    rawBalanceData?: unknown[];
  }) {
    return withTransport('okx', (url, init) => {
      if (url.pathname === '/api/v5/account/config') {
        if (cfg.configError) throw cfg.configError;
        const data =
          cfg.rawConfigData ??
          [
            {
              acctLv: cfg.acctLv ?? '3',
              autoLoan: cfg.autoLoan ?? false,
              enableSpotBorrow: cfg.enableSpotBorrow ?? false,
            },
          ];
        return new Response(JSON.stringify({ code: '0', data }), { status: 200 });
      }
      if (url.pathname === '/api/v5/account/balance') {
        if (cfg.balanceError) throw cfg.balanceError;
        const data = cfg.rawBalanceData ?? [{ details: cfg.details ?? [] }];
        return new Response(JSON.stringify({ code: '0', data }), { status: 200 });
      }
      if (url.pathname === '/api/v5/market/ticker') {
        if (cfg.tickerError) throw cfg.tickerError;
        const data =
          cfg.ticker === null
            ? []
            : [{ instId: 'BTC-USDT', askPx: cfg.ticker?.askPx ?? '100000', last: cfg.ticker?.last ?? '100000' }];
        return new Response(JSON.stringify({ code: '0', data }), { status: 200 });
      }
      if (init.method === 'POST' && url.pathname === '/api/v5/trade/batch-orders') {
        return new Response(JSON.stringify({ code: '0', data: [{ ordId: 'okx-1', sCode: '0' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
    });
  }

  it('multi-currency and portfolio modes: sends tdMode cross, checks autoLoan, and skips balance read when autoLoan is off', async () => {
    for (const acctLv of ['3', '4'] as const) {
      const noLoan = mockOkx({ acctLv, autoLoan: false });
      await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
        marginMode: 'cross',
        tdMode: 'cash',
      });
      expect(noLoan.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /api/v5/account/config',
        'POST /api/v5/trade/batch-orders',
      ]);
      expect(noLoan.sent[1]!.body).toMatchObject({ instId: 'BTC-USDT', tdMode: 'cross', side: 'buy', ordType: 'limit' });
      expect(noLoan.sent[1]!.body).not.toHaveProperty('marginMode');
      expectNoSettingWrites(noLoan.sent);

      const withLoan = mockOkx({ acctLv, autoLoan: true });
      await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
        marginMode: 'cross',
        marginLoan: 'borrow',
      });
      expect(withLoan.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /api/v5/account/config',
        'POST /api/v5/trade/batch-orders',
      ]);
      expect(withLoan.sent[1]!.body).toMatchObject({ tdMode: 'cross' });
      expectNoSettingWrites(withLoan.sent);
    }
  });

  it('lists open/all orders, cancels and reads trades with instType MARGIN and no leaked marginMode', async () => {
    const { sent } = mockOkx({ acctLv: '3', autoLoan: false });
    const trading = (await providerFor('okx', 'margin')).trading!;

    await trading.fetchOpenOrders(SPOT, { marginMode: 'cross' });
    await trading.fetchOpenOrders(undefined, { marginMode: 'cross' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' });
    await trading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'cross' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/trade/orders-pending',
      'GET /api/v5/trade/orders-pending',
      'GET /api/v5/trade/orders-pending',
      'GET /api/v5/trade/orders-history',
      'GET /api/v5/trade/orders-history',
      'GET /api/v5/trade/orders-pending',
      'GET /api/v5/trade/orders-history',
      'GET /api/v5/trade/orders-history',
      'POST /api/v5/trade/cancel-order',
      'GET /api/v5/trade/fills-history',
    ]);
    for (const r of sent) {
      expect(r.body).not.toHaveProperty('marginMode');
      expect(r.body).not.toHaveProperty('type');
    }
    for (const idx of [0, 1, 2, 3, 4, 5, 6, 7, 9]) {
      expect(sent[idx]!.body.instType).toBe('MARGIN');
    }
    expect(sent[8]!.body).toEqual({ instId: 'BTC-USDT', ordId: '123' });
  });

  it('allows loan: borrow in Futures mode (acctLv 2) and Spot mode with enableSpotBorrow: true (acctLv 1)', async () => {
    const futures = mockOkx({ acctLv: '2', autoLoan: false, enableSpotBorrow: false });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
      marginMode: 'cross',
      marginLoan: 'borrow',
    });
    expect(futures.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'POST /api/v5/trade/batch-orders',
    ]);
    expect(futures.sent[1]!.body).toMatchObject({ tdMode: 'cross' });

    const spotBorrow = mockOkx({ acctLv: '1', enableSpotBorrow: true });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
      marginMode: 'cross',
      marginLoan: 'borrow',
    });
    expect(spotBorrow.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'POST /api/v5/trade/batch-orders',
    ]);
    expect(spotBorrow.sent[1]!.body).toMatchObject({ tdMode: 'cross' });
  });

  it('allows loan: none on auto-borrowing accounts when the order fits within free balance (limit buy, market/limit sell, decimal exact)', async () => {
    // Limit buy: 0.01 * 100000 = 1000 USDT <= 1000 free
    const buy = mockOkx({
      acctLv: '3',
      autoLoan: true,
      details: [{ ccy: 'USDT', availBal: '1000', cashBal: '1200', frozenBal: '200' }],
    });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
      marginMode: 'cross',
      marginLoan: 'none',
    });
    expect(buy.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
      'POST /api/v5/trade/batch-orders',
    ]);
    expect(buy.sent[1]!.body).toEqual({ ccy: 'USDT' });

    // Decimal boundary: 0.1 * 0.2 = 0.02 exactly (no IEEE-754 false refusal)
    const exact = mockOkx({
      acctLv: '2',
      details: [{ ccy: 'USDT', availBal: '0.02', cashBal: '0.02', frozenBal: '0' }],
    });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.1, 0.2, {
      marginMode: 'cross',
      marginLoan: 'none',
    });
    expect(exact.sent[2]!.path).toBe('/api/v5/trade/batch-orders');

    // Market sell: checks base currency BTC without needing a ticker
    const sell = mockOkx({
      acctLv: '4',
      autoLoan: true,
      details: [{ ccy: 'BTC', availBal: '0.05', cashBal: '0.05', frozenBal: '0' }],
    });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'market', 'sell', 0.05, undefined, {
      marginMode: 'cross',
      marginLoan: 'none',
    });
    expect(sell.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
      'POST /api/v5/trade/batch-orders',
    ]);
    expect(sell.sent[1]!.body).toEqual({ ccy: 'BTC' });

    // Market buy with loan: none works when autoLoan is off (OKX enforces no-borrow itself)
    const mktNoAuto = mockOkx({ acctLv: '3', autoLoan: false });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'market', 'buy', 0.01, undefined, {
      marginMode: 'cross',
      marginLoan: 'none',
    });
    expect(mktNoAuto.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'POST /api/v5/trade/batch-orders',
    ]);

    // Market buy with loan: borrow works on auto-borrowing accounts
    const mktBorrow = mockOkx({ acctLv: '1', enableSpotBorrow: true });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'market', 'buy', 0.01, undefined, {
      marginMode: 'cross',
      marginLoan: 'borrow',
    });
    expect(mktBorrow.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'POST /api/v5/trade/batch-orders',
    ]);
  });

  it('refuses market buy with loan: none on auto-borrowing OKX accounts because fill cost is unbounded', async () => {
    for (const cfg of [
      { acctLv: '1', enableSpotBorrow: true },
      { acctLv: '2' },
      { acctLv: '3', autoLoan: true },
      { acctLv: '4', autoLoan: true },
    ]) {
      const { sent } = mockOkx({
        ...cfg,
        ticker: { askPx: '100000', last: '100000' },
        details: [{ ccy: 'USDT', availBal: '5000', cashBal: '5000', frozenBal: '0' }],
      });
      const err = await (await providerFor('okx', 'margin')).trading!
        .createOrder(SPOT, 'market', 'buy', 0.01, undefined, { marginMode: 'cross', marginLoan: 'none' })
        .then(() => null, (e: unknown) => e);
      expect(sentOnceError(err, 'orders.place').body).toMatchObject({
        code: 'NOT_SUPPORTED',
        retryable: false,
        message: expect.stringMatching(/market buy.*loan: "none".*limit order.*was not sent/i),
      });
      expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
      // Must refuse right after config read: no ticker, no balance read, no order sent.
      expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/v5/account/config']);
      expectNoSettingWrites(sent);
    }
  });

  it('checks the precision-rounded serialized order cost rather than unrounded input cost on OKX loan: none', async () => {
    // BTC/USDT price tick is 0.1: price 100000.06 serializes as 100000.1, requiring 1000.001 USDT.
    const short = mockOkx({
      acctLv: '3',
      autoLoan: true,
      details: [{ ccy: 'USDT', availBal: '1000.0006', cashBal: '1000.0006', frozenBal: '0' }],
    });
    const shortErr = await (await providerFor('okx', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000.06, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(shortErr, 'orders.place').body).toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
      message: expect.stringMatching(/1000\.001 USDT.*1000\.0006 USDT.*was not sent/i),
    });
    expect(sentOnceError(shortErr, 'orders.place').body.outcome).toBeUndefined();
    expect(short.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
    ]);

    const exact = mockOkx({
      acctLv: '3',
      autoLoan: true,
      details: [{ ccy: 'USDT', availBal: '1000.001', cashBal: '1000.001', frozenBal: '0' }],
    });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000.06, {
      marginMode: 'cross',
      marginLoan: 'none',
    });
    expect(exact.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
      'POST /api/v5/trade/batch-orders',
    ]);
    expect(exact.sent[2]!.body).toMatchObject({ sz: '0.01', px: '100000.1' });
  });

  it('serializes concurrent OKX loan: none placements per account and currency from balance read through dispatch', async () => {
    let freeUsdt = 1000;
    let releaseFirstDispatch!: () => void;
    const firstDispatchGate = new Promise<void>((resolve) => {
      releaseFirstDispatch = resolve;
    });
    let dispatchCount = 0;

    const { sent } = withTransport('okx', async (url, init) => {
      if (url.pathname === '/api/v5/account/config') {
        return new Response(JSON.stringify({ code: '0', data: [{ acctLv: '3', autoLoan: true, enableSpotBorrow: false }] }), { status: 200 });
      }
      if (url.pathname === '/api/v5/account/balance') {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [{ details: [{ ccy: 'USDT', availBal: String(freeUsdt), cashBal: String(freeUsdt), frozenBal: '0' }] }],
          }),
          { status: 200 },
        );
      }
      if (init.method === 'POST' && url.pathname === '/api/v5/trade/batch-orders') {
        dispatchCount += 1;
        if (dispatchCount === 1) {
          await firstDispatchGate;
        }
        const parsed = JSON.parse(init.body ?? '[]') as Array<{ sz: string; px: string }>;
        const cost = Number(parsed[0]!.sz) * Number(parsed[0]!.px);
        freeUsdt -= cost;
        return new Response(JSON.stringify({ code: '0', data: [{ ordId: `okx-${dispatchCount}`, sCode: '0' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
    });

    const tradingA = (await providerFor('okx', 'margin')).trading!;
    const tradingB = (await providerFor('okx', 'margin')).trading!;

    // Two concurrent 600 USDT buys against 1000 USDT free: only the first can proceed.
    const first = tradingA.createOrder(SPOT, 'limit', 'buy', 0.006, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    const second = tradingB.createOrder(SPOT, 'limit', 'buy', 0.006, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    // Let both calls enter preflight, then release the first order's dispatch.
    await new Promise((r) => setTimeout(r, 20));
    releaseFirstDispatch();

    const [r1, r2] = await Promise.allSettled([first, second]);
    expect(r1.status).toBe('fulfilled');
    expect(r2.status).toBe('rejected');
    expect(sentOnceError(r2.status === 'rejected' ? r2.reason : null, 'orders.place').body).toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
      message: expect.stringMatching(/600 USDT.*400 USDT.*was not sent/i),
    });
    expect(sent.filter((r) => r.method === 'POST' && r.path === '/api/v5/trade/batch-orders')).toHaveLength(1);

    // After the second order failed, the lock is released and a 400 USDT order succeeds.
    await tradingB.createOrder(SPOT, 'limit', 'buy', 0.004, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    expect(sent.filter((r) => r.method === 'POST' && r.path === '/api/v5/trade/batch-orders')).toHaveLength(2);
    expect(freeUsdt).toBe(0);
  });

  it('refuses loan: repay before creating a ccxt instance', async () => {
    const trading = (await providerFor('okx', 'margin')).trading!;
    const err = await trading
      .createOrder(SPOT, 'limit', 'sell', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'repay' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(err, 'orders.place').body).toMatchObject({
      code: 'NOT_SUPPORTED',
      retryable: false,
      message: expect.stringMatching(/does not support margin loan "repay".*was not sent/i),
    });
    expect(getCCXTInstance).not.toHaveBeenCalled();
  });

  it('refuses Spot mode (acctLv 1) when enableSpotBorrow is false for both borrow and none, naming enableSpotBorrow and Account mode', async () => {
    const { sent } = mockOkx({ acctLv: '1', enableSpotBorrow: false });
    const trading = (await providerFor('okx', 'margin')).trading!;
    for (const marginLoan of ['borrow', 'none'] as const) {
      const err = await trading
        .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan })
        .then(() => null, (e: unknown) => e);
      expect(sentOnceError(err, 'orders.place').body).toMatchObject({
        code: 'NOT_SUPPORTED',
        retryable: false,
        message: expect.stringMatching(/enableSpotBorrow.*Account mode.*was not sent/i),
      });
      expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    }
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/config',
    ]);
    expectNoSettingWrites(sent);
  });

  it('refuses loan: borrow in multi-currency (3) and portfolio (4) modes when autoLoan is false, naming autoLoan', async () => {
    for (const acctLv of ['3', '4'] as const) {
      const { sent } = mockOkx({ acctLv, autoLoan: false });
      const trading = (await providerFor('okx', 'margin')).trading!;
      const err = await trading
        .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' })
        .then(() => null, (e: unknown) => e);
      expect(sentOnceError(err, 'orders.place').body).toMatchObject({
        code: 'NOT_SUPPORTED',
        retryable: false,
        message: expect.stringMatching(/Auto-borrowing.*autoLoan.*was not sent/i),
      });
      expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
      expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/v5/account/config']);
      expectNoSettingWrites(sent);
    }
  });

  it('refuses loan: none with INSUFFICIENT_FUNDS when order exceeds free balance on any auto-borrowing account', async () => {
    // Multi-currency autoLoan=true, limit buy 1000 > 999.99 free
    const mcBuy = mockOkx({
      acctLv: '3',
      autoLoan: true,
      details: [{ ccy: 'USDT', availBal: '999.99', cashBal: '999.99', frozenBal: '0' }],
    });
    const mcBuyErr = await (await providerFor('okx', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(mcBuyErr, 'orders.place').body).toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
      message: expect.stringMatching(/autoLoan.*1000 USDT.*999\.99 USDT.*was not sent/i),
    });
    expect(sentOnceError(mcBuyErr, 'orders.place').body.outcome).toBeUndefined();
    expect(mcBuy.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
    ]);

    // Portfolio autoLoan=true, sell 0.5 BTC > 0.2 BTC free
    const pmSell = mockOkx({
      acctLv: '4',
      autoLoan: true,
      details: [{ ccy: 'BTC', availBal: '0.2', cashBal: '0.2', frozenBal: '0' }],
    });
    const pmSellErr = await (await providerFor('okx', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'sell', 0.5, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(pmSellErr, 'orders.place').body).toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
      message: expect.stringMatching(/0\.5 BTC.*0\.2 BTC.*was not sent/i),
    });
    expect(pmSell.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
    ]);

    // Inflated availBal vs smaller unborrowed cash (cashBal - frozenBal = 400 < 1000)
    const cashCap = mockOkx({
      acctLv: '3',
      autoLoan: true,
      details: [{ ccy: 'USDT', availBal: '5000', cashBal: '600', frozenBal: '200' }],
    });
    await expect(
      (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
        marginMode: 'cross',
        marginLoan: 'none',
      }),
    ).rejects.toMatchObject({
      body: { code: 'INSUFFICIENT_FUNDS', message: expect.stringMatching(/1000 USDT.*400 USDT.*was not sent/i) },
    });
    expect(cashCap.sent).toHaveLength(2);

    // Currency missing from details => 0 free balance
    mockOkx({ acctLv: '2', details: [] });
    await expect(
      (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
        marginMode: 'cross',
        marginLoan: 'none',
      }),
    ).rejects.toMatchObject({
      body: { code: 'INSUFFICIENT_FUNDS', message: expect.stringMatching(/1000 USDT.*0 USDT.*was not sent/i) },
    });

    // Existing debt (negative cashBal) => 0 free balance => INSUFFICIENT_FUNDS
    mockOkx({
      acctLv: '3',
      autoLoan: true,
      details: [{ ccy: 'USDT', availBal: '0', cashBal: '-50', frozenBal: '0' }],
    });
    await expect(
      (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
        marginMode: 'cross',
        marginLoan: 'none',
      }),
    ).rejects.toMatchObject({
      body: { code: 'INSUFFICIENT_FUNDS', message: expect.stringMatching(/1000 USDT.*0 USDT.*was not sent/i) },
    });

    // Empty availBal falls back to cashBal - frozenBal (1500 - 200 = 1300 >= 1000 => succeeds)
    const fallbackBal = mockOkx({
      acctLv: '3',
      autoLoan: true,
      details: [{ ccy: 'USDT', availBal: '', cashBal: '1500', frozenBal: '200' }],
    });
    await (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
      marginMode: 'cross',
      marginLoan: 'none',
    });
    expect(fallbackBal.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
      'POST /api/v5/trade/batch-orders',
    ]);

    // Spot mode with enableSpotBorrow: true, limit buy exceeds free USDT
    const spotLimit = mockOkx({
      acctLv: '1',
      enableSpotBorrow: true,
      details: [{ ccy: 'USDT', availBal: '900', cashBal: '900', frozenBal: '0' }],
    });
    await expect(
      (await providerFor('okx', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
        marginMode: 'cross',
        marginLoan: 'none',
      }),
    ).rejects.toMatchObject({
      body: { code: 'INSUFFICIENT_FUNDS', message: expect.stringMatching(/enableSpotBorrow.*1000 USDT.*900 USDT.*was not sent/i) },
    });
    expect(spotLimit.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
    ]);
    expectNoSettingWrites(spotLimit.sent);
  });

  it('refuses cleanly without outcome: unknown when config or balance fails, preserving RATE_LIMITED', async () => {
    mockOkx({ configError: new ccxt.NetworkError('offline') });
    const cfgErr = await (await providerFor('okx', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(cfgErr, 'orders.place').body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(cfgErr, 'orders.place').body.outcome).toBeUndefined();

    mockOkx({ acctLv: '3', autoLoan: true, balanceError: new ccxt.RequestTimeout('slow') });
    const balErr = await (await providerFor('okx', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(balErr, 'orders.place').body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(balErr, 'orders.place').body.outcome).toBeUndefined();

    mockOkx({ acctLv: '3', autoLoan: true, balanceError: new ccxt.RateLimitExceeded('too many requests') });
    const rlErr = await (await providerFor('okx', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(rlErr, 'orders.place').body).toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(rlErr, 'orders.place').body.outcome).toBeUndefined();
  });
});

describe('cross margin orders on Gate (#496)', () => {
  function mockGate(cfg: { mode?: string | null; modeError?: Error }, optionOverrides: Record<string, unknown> = {}) {
    return withTransport(
      'gate',
      (url, init) => {
        if (url.pathname === '/api/v4/unified/unified_mode') {
          if (cfg.modeError) throw cfg.modeError;
          return new Response(
            JSON.stringify(cfg.mode === null ? {} : { mode: cfg.mode ?? 'multi_currency', settings: { usdt_futures: true } }),
            { status: 200 },
          );
        }
        if (init.method === 'POST' || init.method === 'DELETE') {
          return new Response(JSON.stringify({ id: 'gate-1', currency_pair: 'BTC_USDT', status: 'open' }), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      },
      { unifiedAccount: false, ...optionOverrides },
    );
  }

  it('reads unified_mode and sends account unified (never cross_margin) with explicit auto_borrow/auto_repay across multi_currency and portfolio', async () => {
    const { sent } = mockGate({ mode: 'multi_currency' });
    const trading = (await providerFor('gate', 'margin')).trading!;

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross' });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
      marginMode: 'cross',
      marginLoan: 'none',
      auto_borrow: true,
      auto_repay: true,
    });
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'cross', marginLoan: 'repay' });

    await trading.fetchOpenOrders(SPOT, { marginMode: 'cross' });
    await trading.fetchOpenOrders(undefined, { marginMode: 'cross' });
    await trading.fetchOrders(SPOT, undefined, undefined, { marginMode: 'cross' });
    await trading.fetchOrders(undefined, undefined, undefined, { marginMode: 'cross' });
    await trading.cancelOrder('123', SPOT, { marginMode: 'cross' });
    await trading.fetchMyTrades(SPOT, undefined, undefined, { marginMode: 'cross' });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
      'GET /api/v4/spot/open_orders',
      'GET /api/v4/spot/open_orders',
      'GET /api/v4/spot/open_orders',
      'GET /api/v4/spot/orders',
      'GET /api/v4/spot/open_orders',
      'GET /api/v4/spot/orders',
      'DELETE /api/v4/spot/orders/123',
      'GET /api/v4/spot/my_trades',
    ]);
    expect(sent[1]!.body).toMatchObject({ currency_pair: 'BTC_USDT', account: 'unified', auto_borrow: false, auto_repay: false });
    expect(sent[3]!.body).toMatchObject({ account: 'unified', auto_borrow: false, auto_repay: false });
    expect(sent[5]!.body).toMatchObject({ account: 'unified', auto_borrow: true, auto_repay: false });
    expect(sent[7]!.body).toMatchObject({ account: 'unified', side: 'sell', type: 'market', auto_borrow: false, auto_repay: true });
    for (const r of sent) {
      expect(r.body.account).not.toBe('cross_margin');
      expect(r.body).not.toHaveProperty('marginMode');
      expect(r.body).not.toHaveProperty('unifiedAccount');
      expect(r.body).not.toHaveProperty('marginLoan');
    }
    for (const r of sent.slice(8)) {
      expect(r.body.account).toBe('unified');
    }
    expectNoSettingWrites(sent);

    const pm = mockGate({ mode: 'portfolio' });
    await (await providerFor('gate', 'margin')).trading!.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, {
      marginMode: 'cross',
      marginLoan: 'borrow',
    });
    expect(pm.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
    ]);
    expect(pm.sent[1]!.body).toMatchObject({ account: 'unified', auto_borrow: true, auto_repay: false });
    expectNoSettingWrites(pm.sent);
  });

  it.each(['classic', 'single_currency'] as const)(
    'refuses %s account mode for none, borrow and repay, naming Account Mode and sending no order',
    async (mode) => {
      const { sent } = mockGate({ mode });
      const trading = (await providerFor('gate', 'margin')).trading!;
      for (const marginLoan of ['none', 'borrow', 'repay'] as const) {
        const err = await trading
          .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan })
          .then(() => null, (e: unknown) => e);
        expect(sentOnceError(err, 'orders.place').body).toMatchObject({
          code: 'NOT_SUPPORTED',
          retryable: false,
          message: expect.stringMatching(/Account Mode.*multi_currency.*portfolio.*was not sent/i),
        });
        expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
      }
      expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /api/v4/unified/unified_mode',
        'GET /api/v4/unified/unified_mode',
        'GET /api/v4/unified/unified_mode',
      ]);
      expectNoSettingWrites(sent);
    },
  );

  it('refuses cleanly without outcome: unknown when unified_mode cannot be read', async () => {
    mockGate({ modeError: new ccxt.RequestTimeout('timeout') });
    const netErr = await (await providerFor('gate', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(netErr, 'orders.place').body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(netErr, 'orders.place').body.outcome).toBeUndefined();

    mockGate({ mode: null });
    const emptyErr = await (await providerFor('gate', 'margin')).trading!
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'borrow' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(emptyErr, 'orders.place').body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringContaining('was not sent'),
    });
    expect(sentOnceError(emptyErr, 'orders.place').body.outcome).toBeUndefined();
  });
});

describe('margin order safety guards (#526)', () => {
  it.each(['bybit', 'okx', 'gate'] as const)(
    '%s: rejects derivative symbols and swap/future metadata with BAD_SYMBOL before preflight or dispatch',
    async (id) => {
      const { ex, sent } = withTransport(id, () => new Response(JSON.stringify({}), { status: 200 }));
      const trading = (await providerFor(id, 'margin')).trading!;

      const colonErr = await trading
        .createOrder(LINEAR, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
        .then(() => null, (e: unknown) => e);
      expect(sentOnceError(colonErr, 'orders.place').body).toMatchObject({
        code: 'BAD_SYMBOL',
        message: expect.stringMatching(/spot margin pair.*derivative contract.*BTC\/USDT:USDT.*was not sent/i),
      });
      expect(sentOnceError(colonErr, 'orders.place').body.outcome).toBeUndefined();

      ex.markets[SPOT] = { ...ex.markets[SPOT], swap: true, contract: true, type: 'swap' };
      const metaErr = await trading
        .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
        .then(() => null, (e: unknown) => e);
      expect(sentOnceError(metaErr, 'orders.place').body).toMatchObject({
        code: 'BAD_SYMBOL',
        message: expect.stringMatching(/spot margin pair.*derivative contract.*BTC\/USDT.*was not sent/i),
      });
      expect(sentOnceError(metaErr, 'orders.place').body.outcome).toBeUndefined();
      expect(sent).toEqual([]);
    },
  );

  it('okx: rejects swap metadata discovered during lazy loadMarkets inside resolveOkxSpendCurrency', async () => {
    const { ex, sent } = withTransport('okx', () => new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 }));
    const savedMarkets = ex.markets;
    ex.markets = undefined;
    ex.loadMarkets = async () => {
      ex.markets = {
        ...savedMarkets,
        [SPOT]: { ...savedMarkets[SPOT], spot: false, swap: true, contract: true, type: 'swap' },
      };
      return ex.markets;
    };

    const trading = (await providerFor('okx', 'margin')).trading!;
    const err = await trading
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(err, 'orders.place').body).toMatchObject({
      code: 'BAD_SYMBOL',
      message: expect.stringMatching(/derivative contract.*BTC\/USDT.*was not sent/i),
    });
    expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it('gate: refuses margin market buy without price or cost before reading unified_mode or dispatching', async () => {
    const { sent } = withTransport(
      'gate',
      (url, init) => {
        if (url.pathname === '/api/v4/unified/unified_mode') {
          return new Response(JSON.stringify({ mode: 'multi_currency' }), { status: 200 });
        }
        if (init.method === 'POST') {
          return new Response(JSON.stringify({ id: 'gate-1', currency_pair: 'BTC_USDT', status: 'open' }), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      },
      { unifiedAccount: false },
    );
    const trading = (await providerFor('gate', 'margin')).trading!;

    const err = await trading
      .createOrder(SPOT, 'market', 'buy', 0.01, undefined, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(err, 'orders.place').body).toMatchObject({
      code: 'NOT_SUPPORTED',
      retryable: false,
      message: expect.stringMatching(/quote-currency sizing.*limit order.*was not sent/i),
    });
    expect(sentOnceError(err, 'orders.place').body.outcome).toBeUndefined();
    expect(sent).toEqual([]);

    // Limit buy, market sell, market buy with price, and market buy with cost still proceed.
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    await trading.createOrder(SPOT, 'market', 'sell', 0.01, undefined, { marginMode: 'cross', marginLoan: 'none' });
    await trading.createOrder(SPOT, 'market', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    await trading.createOrder(SPOT, 'market', 'buy', 0.01, undefined, { marginMode: 'cross', marginLoan: 'none', cost: 1000 });
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
      'GET /api/v4/unified/unified_mode',
      'POST /api/v4/spot/orders',
    ]);
  });

  function setupOkxGuard(
    apiKey: string,
    opts: {
      autoLoan?: boolean;
      freeUsdt?: () => string;
      onPlace: () => Response | Promise<Response>;
      onOrderLookup?: (url: URL) => Response | Promise<Response>;
    },
  ) {
    const res = withTransport('okx', (url, init) => {
      if (url.pathname === '/api/v5/account/config') {
        return new Response(
          JSON.stringify({ code: '0', data: [{ acctLv: '3', autoLoan: opts.autoLoan ?? true, enableSpotBorrow: false }] }),
          { status: 200 },
        );
      }
      if (url.pathname === '/api/v5/account/balance') {
        const free = opts.freeUsdt ? opts.freeUsdt() : '2000';
        return new Response(
          JSON.stringify({ code: '0', data: [{ details: [{ ccy: 'USDT', availBal: free, cashBal: free, frozenBal: '0' }] }] }),
          { status: 200 },
        );
      }
      if (url.pathname === '/api/v5/trade/order') {
        if (opts.onOrderLookup) return opts.onOrderLookup(url);
        return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
      }
      if (init.method === 'POST' && url.pathname === '/api/v5/trade/batch-orders') {
        return opts.onPlace();
      }
      return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
    });
    res.ex.apiKey = apiKey;
    return res;
  }

  it('okx: holds subsequent loan: none orders after an unknown outcome until order lookup finds the order', async () => {
    let placeCalls = 0;
    let lookupMode: 'timeout' | 'found' = 'timeout';
    const lookupQueries: Array<{ instId: string | null; clOrdId: string | null }> = [];
    const { sent } = setupOkxGuard('okx-guard-found', {
      onPlace: () => {
        placeCalls += 1;
        if (placeCalls === 1) throw new ccxt.RequestTimeout('timed out');
        return new Response(JSON.stringify({ code: '0', data: [{ ordId: 'okx-2', sCode: '0' }] }), { status: 200 });
      },
      onOrderLookup: (url) => {
        lookupQueries.push({ instId: url.searchParams.get('instId'), clOrdId: url.searchParams.get('clOrdId') });
        if (lookupMode === 'timeout') throw new ccxt.RequestTimeout('lookup timeout');
        return new Response(
          JSON.stringify({ code: '0', data: [{ ordId: 'okx-1', clOrdId: 'cid-found-1', state: 'live' }] }),
          { status: 200 },
        );
      },
    });
    const trading = (await providerFor('okx', 'margin')).trading!;

    const firstErr = await trading
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none', clientOrderId: 'cid-found-1' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(firstErr, 'orders.place').body.outcome).toBe('unknown');

    const beforeBlocked = sent.length;
    const blockedErr = await trading
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(blockedErr, 'orders.place').body).toMatchObject({
      code: 'INVALID_ORDER',
      retryable: true,
      message: expect.stringMatching(/previous order's outcome is unconfirmed.*was not sent/i),
    });
    expect(sent.slice(beforeBlocked).map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/v5/trade/order']);
    expect(lookupQueries[0]).toEqual({ instId: 'BTC-USDT', clOrdId: 'cid-found-1' });
    expect(placeCalls).toBe(1);

    lookupMode = 'found';
    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    expect(placeCalls).toBe(2);
    expect(lookupQueries).toHaveLength(2);
  });

  it('okx: clears the uncertain hold when OKX confirms order not found (51603 / OrderNotFound)', async () => {
    let placeCalls = 0;
    const { sent } = setupOkxGuard('okx-guard-51603', {
      onPlace: () => {
        placeCalls += 1;
        if (placeCalls === 1) throw new ccxt.NetworkError('connection reset');
        return new Response(JSON.stringify({ code: '0', data: [{ ordId: 'okx-2', sCode: '0' }] }), { status: 200 });
      },
      onOrderLookup: () =>
        new Response(JSON.stringify({ code: '1', data: [{ sCode: '51603', sMsg: 'Order does not exist' }] }), { status: 200 }),
    });
    const trading = (await providerFor('okx', 'margin')).trading!;

    const firstErr = await trading
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none', clOrdId: 'cid-missing-1' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(firstErr, 'orders.place').body.outcome).toBe('unknown');

    await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    expect(placeCalls).toBe(2);
    expect(sent.filter((r) => r.path === '/api/v5/trade/order')).toHaveLength(1);
  });

  it('okx: blocks loan: none orders without clOrdId until the hold TTL expires', async () => {
    vi.useFakeTimers();
    try {
      let placeCalls = 0;
      const { sent } = setupOkxGuard('okx-guard-ttl', {
        onPlace: () => {
          placeCalls += 1;
          if (placeCalls === 1) throw new ccxt.RequestTimeout('timed out');
          return new Response(JSON.stringify({ code: '0', data: [{ ordId: 'okx-2', sCode: '0' }] }), { status: 200 });
        },
      });
      const trading = (await providerFor('okx', 'margin')).trading!;

      const firstErr = await trading
        .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
        .then(() => null, (e: unknown) => e);
      expect(sentOnceError(firstErr, 'orders.place').body.outcome).toBe('unknown');

      const beforeBlocked = sent.length;
      const blockedErr = await trading
        .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
        .then(() => null, (e: unknown) => e);
      expect(sentOnceError(blockedErr, 'orders.place').body).toMatchObject({
        code: 'INVALID_ORDER',
        retryable: true,
        message: expect.stringMatching(/previous order's outcome is unconfirmed.*was not sent/i),
      });
      expect(sent.slice(beforeBlocked)).toEqual([]);

      await vi.advanceTimersByTimeAsync(30_000);
      await trading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' });
      expect(placeCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('okx: does not block subsequent orders after deterministic rejections or when autoLoan is off', async () => {
    let placeCalls = 0;
    const det = setupOkxGuard('okx-guard-deterministic', {
      onPlace: () => {
        placeCalls += 1;
        if (placeCalls === 1) {
          return new Response(
            JSON.stringify({ code: '1', data: [{ sCode: '51008', sMsg: 'Insufficient balance' }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ code: '0', data: [{ ordId: 'okx-2', sCode: '0' }] }), { status: 200 });
      },
    });
    const detTrading = (await providerFor('okx', 'margin')).trading!;

    const detErr = await detTrading
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(detErr, 'orders.place').body.outcome).toBeUndefined();
    await detTrading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    expect(det.sent.filter((r) => r.path === '/api/v5/trade/order')).toEqual([]);
    expect(placeCalls).toBe(2);

    let offCalls = 0;
    const off = setupOkxGuard('okx-guard-autoloan-off', {
      autoLoan: false,
      onPlace: () => {
        offCalls += 1;
        if (offCalls === 1) throw new ccxt.RequestTimeout('timed out');
        return new Response(JSON.stringify({ code: '0', data: [{ ordId: 'okx-2', sCode: '0' }] }), { status: 200 });
      },
    });
    const offTrading = (await providerFor('okx', 'margin')).trading!;
    const offErr = await offTrading
      .createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' })
      .then(() => null, (e: unknown) => e);
    expect(sentOnceError(offErr, 'orders.place').body.outcome).toBe('unknown');
    await offTrading.createOrder(SPOT, 'limit', 'buy', 0.01, 100_000, { marginMode: 'cross', marginLoan: 'none' });
    expect(off.sent.filter((r) => r.path === '/api/v5/trade/order')).toEqual([]);
    expect(offCalls).toBe(2);
  });

  it('okx: reconciles via fetchOrder fallback when privateGetTradeOrder is unavailable and handles ContractError unknown outcomes', async () => {
    const fetchOrder = vi.fn(async () => ({ id: 'okx-1', status: 'closed' }));
    const mockEx: Record<string, unknown> = {
      id: 'okx',
      name: 'OKX',
      apiKey: 'okx-guard-fetchorder',
      options: { defaultType: 'margin' },
      markets: { [SPOT]: { id: 'BTC-USDT', symbol: SPOT, base: 'BTC', quote: 'USDT', spot: true, type: 'spot' } },
      market: (sym: string) => ({ id: 'BTC-USDT', symbol: sym, base: 'BTC', quote: 'USDT', spot: true, type: 'spot' }),
      amountToPrecision: (_sym: string, val: number) => String(val),
      priceToPrecision: (_sym: string, val: number) => String(val),
      privateGetAccountConfig: async () => ({ code: '0', data: [{ acctLv: '3', autoLoan: true }] }),
      privateGetAccountBalance: async () => ({
        code: '0',
        data: [{ details: [{ ccy: 'USDT', availBal: '2000', cashBal: '2000', frozenBal: '0' }] }],
      }),
      fetchOrder,
    };

    const config = { exchangeId: 'okx', marketType: 'margin' as const };
    const order = {
      symbol: SPOT,
      type: 'limit',
      side: 'buy',
      amount: 0.01,
      price: 100_000,
      params: { marginMode: 'cross', marginLoan: 'none', clOrdId: 'cid-fallback-1' },
    };

    await expect(
      runMarginPlace(mockEx, config, order, async () => {
        throw ContractError.of('TIMEOUT', 'Order outcome unknown.', { outcome: 'unknown', retryable: false });
      }),
    ).rejects.toMatchObject({ body: { outcome: 'unknown' } });

    const ok = await runMarginPlace(mockEx, config, order, async () => ({ id: 'okx-2' }));
    expect(ok).toEqual({ id: 'okx-2' });
    expect(fetchOrder).toHaveBeenCalledWith('', SPOT, { clOrdId: 'cid-fallback-1' });
  });
});
