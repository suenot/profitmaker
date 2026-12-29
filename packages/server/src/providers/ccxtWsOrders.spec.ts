import { readFileSync } from 'node:fs';
import ccxt from 'ccxt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractError } from '../market/errors';
import { fromServerFactory } from '../market/adapter';
import { placeOnce } from '../market/placing';
import {
  cancelOrderMaybeWs,
  canCancelOrderWs,
  canCreateOrderWs,
  createOrderMaybeWs,
  isOrderSocketOpen,
} from './ccxtWsOrders';

/**
 * WebSocket order routing for the ccxt provider (#444):
 * - warms the account's pro WebSocket when orders or positions are read (not on order send);
 * - routes createOrder / cancelOrder through createOrderWs / cancelOrderWs while the socket is open;
 * - falls back to REST when the exchange lacks WS methods, the socket is closed before sending, or
 *   the order carries parameters the WS method drops or rejects;
 * - never retries over REST when a WS order's answer is lost, letting placeOnce find it by client_order_id.
 */

interface FakeClient {
  url: string;
  connection: { readyState: number };
  subscriptions: Record<string, unknown>;
  futures: Record<string, unknown>;
  error?: unknown;
  isOpen: () => boolean;
  connect: ReturnType<typeof vi.fn>;
}

const cacheState = vi.hoisted(() => ({
  regular: null as any,
  pro: null as any,
  cachedPro: undefined as any,
  getCalls: [] as any[],
}));

vi.mock('../services/ccxtCache', () => ({
  getCCXTInstance: vi.fn(async (config: any) => {
    cacheState.getCalls.push({ ...config });
    if (config?.ccxtType === 'pro') {
      cacheState.cachedPro = cacheState.pro;
      return cacheState.pro;
    }
    return cacheState.regular;
  }),
  peekCCXTInstance: vi.fn((config: any) => {
    if (config?.ccxtType === 'pro') return cacheState.cachedPro;
    return cacheState.regular;
  }),
  releaseCCXTInstance: vi.fn(async () => undefined),
}));

const { ccxtProviderFactory } = await import('./ccxtProvider');

const MARKETS: Record<string, any[]> = JSON.parse(
  readFileSync(new URL('../testing/ccxtMarkets.json', import.meta.url), 'utf8'),
);
const KEYS = {
  apiKey: 'testkey',
  secret: 'dGVzdHNlY3JldA==',
  password: 'testpassword',
  uid: '1',
  walletAddress: '0x' + '1'.repeat(40),
  privateKey: '0x' + '2'.repeat(64),
};

const WS_URL = 'wss://fake.exchange/ws/trade';

function makeFakeClient(url: string, initialReadyState = 0): FakeClient {
  const client: FakeClient = {
    url,
    connection: { readyState: initialReadyState },
    subscriptions: {},
    futures: {},
    isOpen() {
      return this.error === undefined && this.connection.readyState === 1;
    },
    connect: vi.fn(async () => {
      client.error = undefined;
      client.connection.readyState = 1;
      return url;
    }),
  };
  return client;
}

function makeFakeVenue(opts: {
  id?: string;
  hasWs?: boolean;
  requireAuth?: boolean;
  failConnect?: boolean;
  defaultType?: string;
  timeout?: number;
  restTimeout?: number;
  amountToPrecision?: (symbol: string, amount: number) => string;
  onAuthenticate?: () => Promise<any>;
  onCreateWs?: (...args: any[]) => Promise<any>;
  onCancelWs?: (...args: any[]) => Promise<any>;
  onCancelRest?: (...args: any[]) => Promise<any>;
  openOrders?: any[];
} = {}) {
  const id = opts.id ?? (opts.requireAuth ? 'bit2me' : 'pacifica');
  const hasWs = opts.hasWs ?? true;
  const openOrders = opts.openOrders ?? [];
  const restOrders: any[] = [];
  const wsOrders: any[] = [];
  let seq = 0;

  const makeOrder = (
    symbol: string,
    type: string,
    side: string,
    amount: number,
    price: number | undefined,
    params: any,
    via: 'rest' | 'ws',
  ) => ({
    id: `${via}-${++seq}`,
    clientOrderId: params?.clientOrderId,
    symbol,
    type,
    side,
    amount,
    price,
    status: 'open',
    timestamp: Date.now(),
  });

  const regular: any = {
    id,
    name: id,
    ...(opts.restTimeout !== undefined ? { timeout: opts.restTimeout } : {}),
    has: {
      fetchOrders: true,
      fetchOpenOrders: true,
      fetchPositions: true,
      createOrder: true,
      cancelOrder: true,
    },
    options: { defaultType: opts.defaultType ?? 'spot' },
    fetchOrders: vi.fn(async () => [...openOrders]),
    fetchOpenOrders: vi.fn(async () => [...openOrders]),
    fetchPositions: vi.fn(async () => []),
    createOrder: vi.fn(async (symbol: string, type: string, side: string, amount: number, price?: number, params?: any) => {
      const order = makeOrder(symbol, type, side, amount, price, params, 'rest');
      restOrders.push(order);
      openOrders.push(order);
      return order;
    }),
    cancelOrder: vi.fn(async (orderId: string, symbol?: string, params?: any) => {
      if (opts.onCancelRest) return opts.onCancelRest(orderId, symbol, params);
      return {
        id: orderId,
        symbol: symbol ?? 'BTC/USDT',
        status: 'canceled',
        info: { via: 'rest', params },
      };
    }),
  };

  const proClients: Record<string, FakeClient> = {};
  const proUrls = id === 'pacifica' ? { api: { ws: { public: WS_URL } } } : { api: { ws: WS_URL } };
  const pro: any = {
    id,
    name: id,
    ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
    ...(opts.amountToPrecision ? { amountToPrecision: opts.amountToPrecision } : {}),
    has: {
      createOrderWs: hasWs,
      cancelOrderWs: hasWs,
    },
    urls: proUrls,
    options: { defaultType: opts.defaultType ?? 'spot' },
    clients: proClients,
    client: vi.fn((url: string) => {
      if (!proClients[url]) {
        const c = makeFakeClient(url, 0);
        if (opts.failConnect) {
          c.connect = vi.fn(async () => {
            c.error = new ccxt.NetworkError('connect failed');
            throw c.error;
          });
        }
        proClients[url] = c;
      }
      return proClients[url];
    }),
    createOrderWs: vi.fn(async (symbol: string, type: string, side: string, amount: number, price?: number, params?: any) => {
      if (opts.onCreateWs) return opts.onCreateWs(symbol, type, side, amount, price, params);
      const order = makeOrder(symbol, type, side, amount, price, params, 'ws');
      wsOrders.push(order);
      openOrders.push(order);
      return order;
    }),
    cancelOrderWs: vi.fn(async (orderId: string, symbol?: string, params?: any) => {
      if (opts.onCancelWs) return opts.onCancelWs(orderId, symbol, params);
      return {
        id: orderId,
        symbol: symbol ?? 'BTC/USDT',
        status: 'canceled',
        info: { via: 'ws', params },
      };
    }),
  };

  if (opts.requireAuth) {
    pro.authenticate = vi.fn(async () => {
      if (opts.onAuthenticate) return opts.onAuthenticate();
      const c = pro.client(WS_URL);
      await c.connect();
      c.subscriptions.authenticated = true;
      return true;
    });
  }

  cacheState.regular = regular;
  cacheState.pro = pro;
  cacheState.cachedPro = undefined;
  cacheState.getCalls = [];

  return { regular, pro, openOrders, restOrders, wsOrders };
}

function makeSyntheticMarket(id: string, kind: 'spot' | 'linear' | 'inverse', symbol?: string) {
  if (kind === 'spot') {
    return {
      id,
      symbol: symbol ?? 'BTC/USDT',
      base: 'BTC',
      quote: 'USDT',
      baseId: 'BTC',
      quoteId: 'USDT',
      type: 'spot',
      spot: true,
      swap: false,
      future: false,
      option: false,
      margin: false,
      contract: false,
      active: true,
      precision: { amount: 1e-8, price: 0.01 },
      limits: {},
      info: {},
    };
  }
  const linear = kind === 'linear';
  return {
    id,
    symbol: symbol ?? (linear ? 'BTC/USDT:USDT' : 'BTC/USD:BTC'),
    base: 'BTC',
    quote: linear ? 'USDT' : 'USD',
    settle: linear ? 'USDT' : 'BTC',
    baseId: 'BTC',
    quoteId: linear ? 'USDT' : 'USD',
    settleId: linear ? 'USDT' : 'BTC',
    type: 'swap',
    spot: false,
    swap: true,
    future: false,
    option: false,
    margin: false,
    contract: true,
    linear,
    inverse: !linear,
    contractSize: 1,
    active: true,
    precision: { amount: 1, price: 0.01 },
    limits: {},
    info: {},
  };
}

const config = { exchangeId: 'pacifica', marketType: 'spot', apiKey: 'k', secret: 's' };
const authConfig = { exchangeId: 'bit2me', marketType: 'spot', apiKey: 'k', secret: 's' };
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  cacheState.regular = null;
  cacheState.pro = null;
  cacheState.cachedPro = undefined;
  cacheState.getCalls = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ccxt WebSocket orders on a made-up exchange (#444)', () => {
  it('uses REST and does not open a pro connection at order time before orders or positions are read', async () => {
    const { regular, pro } = makeFakeVenue();
    const trading = (await ccxtProviderFactory.create(config)).trading!;

    const placed = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000, { clientOrderId: 'c1' });
    expect(placed).toMatchObject({ id: 'rest-1' });
    expect(regular.createOrder).toHaveBeenCalledTimes(1);
    expect(pro.createOrderWs).not.toHaveBeenCalled();
    expect(pro.client).not.toHaveBeenCalled();
    expect(cacheState.getCalls.some((c) => c.ccxtType === 'pro')).toBe(false);

    const canceled = await trading.cancelOrder('rest-1', 'BTC/USDT');
    expect(canceled).toMatchObject({ info: { via: 'rest' } });
    expect(regular.cancelOrder).toHaveBeenCalledTimes(1);
    expect(pro.cancelOrderWs).not.toHaveBeenCalled();
    expect(cacheState.getCalls.some((c) => c.ccxtType === 'pro')).toBe(false);
  });

  it('opens the pro socket when orders are read and routes subsequent orders and cancels over WebSocket', async () => {
    const { regular, pro } = makeFakeVenue();
    const trading = (await ccxtProviderFactory.create(config)).trading!;

    await trading.fetchOpenOrders('BTC/USDT');
    await flush();
    expect(pro.client).toHaveBeenCalledWith(WS_URL);
    expect(pro.clients[WS_URL]?.isOpen()).toBe(true);

    // A fresh provider instance (as adapter.ts makes per request) reuses the warmed pro socket.
    const nextTrading = (await ccxtProviderFactory.create(config)).trading!;
    const placed = await nextTrading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000, { clientOrderId: 'c2' });
    expect(placed).toMatchObject({ id: 'ws-1' });
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.createOrder).not.toHaveBeenCalled();

    const canceled = await nextTrading.cancelOrder('ws-1', 'BTC/USDT');
    expect(canceled).toMatchObject({ info: { via: 'ws' } });
    expect(pro.cancelOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.cancelOrder).not.toHaveBeenCalled();
  });

  it('also opens the pro socket when positions are read', async () => {
    const { regular, pro } = makeFakeVenue();
    const trading = (await ccxtProviderFactory.create({ ...config, marketType: 'futures' })).trading!;

    await trading.fetchPositions(['BTC/USDT:USDT']);
    await flush();
    expect(pro.clients[WS_URL]?.isOpen()).toBe(true);

    const placed = await trading.createOrder('BTC/USDT:USDT', 'limit', 'buy', 1, 50_000, { clientOrderId: 'c3' });
    expect(placed).toMatchObject({ id: 'ws-1' });
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.createOrder).not.toHaveBeenCalled();
  });

  it('falls back to REST when the exchange does not support createOrderWs / cancelOrderWs', async () => {
    const { regular, pro } = makeFakeVenue({ hasWs: false });
    const trading = (await ccxtProviderFactory.create(config)).trading!;

    await trading.fetchOrders('BTC/USDT');
    await flush();
    expect(pro.client).not.toHaveBeenCalled();

    const placed = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(placed).toMatchObject({ id: 'rest-1' });
    expect(regular.createOrder).toHaveBeenCalledTimes(1);
    expect(pro.createOrderWs).not.toHaveBeenCalled();
  });

  it('falls back to REST when the socket is closed, connecting, or still authenticating, and uses WS again after re-warming', async () => {
    const { regular, pro } = makeFakeVenue({ requireAuth: true });
    const trading = (await ccxtProviderFactory.create(authConfig)).trading!;

    await trading.fetchOrders('BTC/USDT');
    await flush();
    expect(pro.authenticate).toHaveBeenCalledTimes(1);
    expect(pro.clients[WS_URL]?.isOpen()).toBe(true);

    // Closed socket before order send (readyState = 3 CLOSED).
    pro.clients[WS_URL].connection.readyState = 3;
    const placed = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(placed).toMatchObject({ id: 'rest-1' });
    expect(regular.createOrder).toHaveBeenCalledTimes(1);
    expect(pro.createOrderWs).not.toHaveBeenCalled();

    const canceled = await trading.cancelOrder('rest-1', 'BTC/USDT');
    expect(canceled).toMatchObject({ info: { via: 'rest' } });
    expect(regular.cancelOrder).toHaveBeenCalledTimes(1);
    expect(pro.cancelOrderWs).not.toHaveBeenCalled();

    // Still connecting (readyState = 0 CONNECTING).
    pro.clients[WS_URL].connection.readyState = 0;
    await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(regular.createOrder).toHaveBeenCalledTimes(2);
    expect(pro.createOrderWs).not.toHaveBeenCalled();

    // Socket open on a brand-new client whose auth handshake is still in flight.
    const handshaking = makeFakeClient(WS_URL, 1);
    handshaking.subscriptions.authenticated = true;
    handshaking.futures.authenticated = Promise.resolve();
    pro.clients[WS_URL] = handshaking;
    await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(regular.createOrder).toHaveBeenCalledTimes(3);
    expect(pro.createOrderWs).not.toHaveBeenCalled();

    // Client deleted after onClose.
    delete pro.clients[WS_URL];
    await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(regular.createOrder).toHaveBeenCalledTimes(4);
    expect(pro.createOrderWs).not.toHaveBeenCalled();

    // Reading orders again reopens and re-authenticates the socket, so the next order goes over WS.
    await trading.fetchOpenOrders('BTC/USDT');
    await flush();
    expect(pro.authenticate).toHaveBeenCalledTimes(2);
    expect(pro.clients[WS_URL]?.isOpen()).toBe(true);

    const viaWs = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(viaWs).toMatchObject({ id: 'ws-5' });
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);
  });

  it('falls back to REST when an authenticated client silently replaces its underlying connection until re-warmed', async () => {
    const { regular, pro } = makeFakeVenue({ requireAuth: true });
    const trading = (await ccxtProviderFactory.create(authConfig)).trading!;

    await trading.fetchOrders('BTC/USDT');
    await flush();
    expect(pro.authenticate).toHaveBeenCalledTimes(1);

    const first = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(first).toMatchObject({ id: 'ws-1' });
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);

    // Client wrapper keeps the same object identity and stale subscriptions,
    // but swaps in a fresh underlying WebSocket connection after a reconnect.
    pro.clients[WS_URL].connection = { readyState: 1 };

    const fallback = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(fallback).toMatchObject({ id: 'rest-2' });
    expect(regular.createOrder).toHaveBeenCalledTimes(1);
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);

    // Reading orders re-authenticates the replacement connection, resuming WS orders.
    await trading.fetchOpenOrders('BTC/USDT');
    await flush();
    expect(pro.authenticate).toHaveBeenCalledTimes(2);

    const resumed = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(resumed).toMatchObject({ id: 'ws-3' });
    expect(pro.createOrderWs).toHaveBeenCalledTimes(2);
  });

  it('does not break order reads when WS warm-up fails and backs off before retrying', async () => {
    const { regular, pro } = makeFakeVenue({ failConnect: true });
    const trading = (await ccxtProviderFactory.create(config)).trading!;

    expect(await trading.fetchOpenOrders('BTC/USDT')).toEqual([]);
    await flush();
    expect(pro.clients[WS_URL]?.connect).toHaveBeenCalledTimes(1);

    // A back-to-back poll respects the failure cooldown rather than hammering connect().
    expect(await trading.fetchOrders('BTC/USDT')).toEqual([]);
    await flush();
    expect(pro.clients[WS_URL]?.connect).toHaveBeenCalledTimes(1);

    // Orders continue to succeed over REST.
    const placed = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(placed).toMatchObject({ id: 'rest-1' });
    expect(regular.createOrder).toHaveBeenCalledTimes(1);
    expect(pro.createOrderWs).not.toHaveBeenCalled();
  });

  it('sends only one order when the WS answer is lost and finds it by client_order_id via placeOnce', async () => {
    const openOrders: any[] = [];
    const { regular, pro } = makeFakeVenue({
      openOrders,
      onCreateWs: async (symbol, type, side, amount, price, params) => {
        // The exchange accepted the order on its book, then the WS answer timed out.
        openOrders.push({
          id: 'exchange-99',
          clientOrderId: params?.clientOrderId,
          symbol,
          type,
          side,
          amount,
          price,
          status: 'open',
          timestamp: Date.now(),
        });
        throw new ccxt.RequestTimeout('ws answer lost');
      },
    });

    const provider = fromServerFactory(ccxtProviderFactory, { kind: 'builtin', allExchanges: () => ['pacifica'] });
    const req = { exchange: 'pacifica', accountId: 'acc-1', market: 'spot' as const, config };

    // Warm the WS socket by reading orders first.
    await provider.account!.orders({ ...req, symbol: 'BTC/USDT', status: 'open' });
    await flush();
    expect(pro.clients[WS_URL]?.isOpen()).toBe(true);

    vi.useFakeTimers();
    const placing = placeOnce(provider, req, {
      symbol: 'BTC/USDT',
      side: 'buy',
      type: 'limit',
      amount: 0.25,
      price: 50_000,
      client_order_id: 'cid-lost-1',
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const found = await placing;

    expect(found).toMatchObject({ id: 'exchange-99', client_order_id: 'cid-lost-1', symbol: 'BTC/USDT' });
    // Exactly ONE order was sent, and REST was NEVER called as a retry.
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.createOrder).not.toHaveBeenCalled();
  });

  it('sends only one order when the WS socket drops mid-flight and reports unknown if not found', async () => {
    const { regular, pro } = makeFakeVenue({
      onCreateWs: async () => {
        // Connection drops after the request left; no order appears on the book.
        pro.clients[WS_URL].connection.readyState = 3;
        throw new ccxt.NetworkError('connection closed by remote server, closing code 1006');
      },
    });

    const provider = fromServerFactory(ccxtProviderFactory, { kind: 'builtin', allExchanges: () => ['pacifica'] });
    const req = { exchange: 'pacifica', accountId: 'acc-1', market: 'spot' as const, config };

    await provider.account!.orders({ ...req, symbol: 'BTC/USDT', status: 'open' });
    await flush();

    vi.useFakeTimers();
    let caught: unknown;
    const placing = placeOnce(provider, req, {
      symbol: 'BTC/USDT',
      side: 'buy',
      type: 'limit',
      amount: 0.25,
      price: 50_000,
      client_order_id: 'cid-lost-2',
    }).catch((err) => {
      caught = err;
    });

    await vi.advanceTimersByTimeAsync(15_000);
    await placing;

    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.createOrder).not.toHaveBeenCalled();
    expect(caught).toBeInstanceOf(ContractError);
    expect((caught as ContractError).body).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: false,
      outcome: 'unknown',
    });
    expect((caught as ContractError).body.message).toContain('The server looked for the order there and did not find it.');
  });

  it('fills missing symbol/side/type/amount on sparse WS order replies without fabricating an id', async () => {
    makeFakeVenue({
      onCreateWs: async () => ({ id: 'sparse-1', symbol: undefined, side: undefined, type: undefined, amount: undefined }),
      onCancelWs: async (id) => ({ id, symbol: undefined, status: 'canceled' }),
    });
    const provider = fromServerFactory(ccxtProviderFactory, { kind: 'builtin', allExchanges: () => ['pacifica'] });
    const req = { exchange: 'pacifica', accountId: 'acc-1', market: 'spot' as const, config };

    await provider.account!.orders({ ...req, symbol: 'BTC/USDT', status: 'open' });
    await flush();

    const placed = await provider.account!.placeOrder!({
      ...req,
      order: { symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.5, price: 50_000, client_order_id: 'cid-sparse' },
    });
    expect(placed).toMatchObject({ id: 'sparse-1', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.5, price: 50_000 });

    const canceled = await provider.account!.cancelOrder!({ ...req, order_id: 'sparse-1', symbol: 'BTC/USDT' });
    expect(canceled).toMatchObject({ id: 'sparse-1', symbol: 'BTC/USDT', status: 'canceled' });

    // A reply without an id still triggers the unknown-outcome guard in adapter.ts.
    cacheState.pro.createOrderWs.mockResolvedValueOnce({ id: undefined, symbol: undefined });
    await expect(
      provider.account!.placeOrder!({
        ...req,
        order: { symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.5, price: 50_000 },
      }),
    ).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE', outcome: 'unknown', retryable: false } });
  });

  it('routes trigger cancel fallback over REST where WS lacks trigger cancel, and over WS on Binance linear', async () => {
    // OKX: plain cancel goes over WS; after OrderNotFound refusal, trigger cancel falls back to REST.
    const okxUrl = 'wss://ws.okx.com:443/ws/v5/private';
    const okx = makeFakeVenue({
      id: 'okx',
      onCancelWs: async () => {
        throw new ccxt.OrderNotFound('not a plain order');
      },
      onCancelRest: async (id, symbol, params) => ({ id, symbol, status: 'canceled', info: { via: 'rest', params } }),
    });
    okx.pro.urls = { api: { ws: 'wss://ws.okx.com:443/ws/v5' } };
    okx.pro.getUrl = () => okxUrl;
    const okxClient = makeFakeClient(okxUrl, 1);
    okxClient.subscriptions.authenticated = true;
    okx.pro.clients[okxUrl] = okxClient;
    cacheState.cachedPro = okx.pro;

    const okxTrading = (await ccxtProviderFactory.create({ ...config, exchangeId: 'okx' })).trading!;
    const okxRes = await okxTrading.cancelOrder('algo-1', 'BTC/USDT');
    expect(okx.pro.cancelOrderWs).toHaveBeenCalledTimes(1);
    expect(okx.regular.cancelOrder).toHaveBeenCalledWith('algo-1', 'BTC/USDT', { trigger: true });
    expect(okxRes).toMatchObject({ info: { via: 'rest', params: { trigger: true } } });

    // Binance linear: plain cancel refused over WS, then { trigger: true } also cancels over WS.
    const binanceUrl = 'wss://ws-fapi.binance.com/ws-fapi/v1';
    const binance = makeFakeVenue({
      id: 'binance',
      defaultType: 'swap',
      onCancelWs: async (id, symbol, params) => {
        if (!params?.trigger) throw new ccxt.OrderNotFound('not a plain order');
        return { id, symbol, status: 'canceled', info: { via: 'ws', params } };
      },
    });
    binance.pro.urls = { api: { ws: { 'ws-api': { linear: binanceUrl } } } };
    binance.pro.clients[binanceUrl] = makeFakeClient(binanceUrl, 1);
    cacheState.cachedPro = binance.pro;

    const binanceTrading = (await ccxtProviderFactory.create({ ...config, exchangeId: 'binance', marketType: 'futures' })).trading!;
    const binanceRes = await binanceTrading.cancelOrder('algo-2', 'BTC/USDT:USDT');
    expect(binance.pro.cancelOrderWs).toHaveBeenCalledTimes(2);
    expect(binance.pro.cancelOrderWs).toHaveBeenLastCalledWith('algo-2', 'BTC/USDT:USDT', { trigger: true });
    expect(binance.regular.cancelOrder).not.toHaveBeenCalled();
    expect(binanceRes).toMatchObject({ info: { via: 'ws', params: { trigger: true } } });
  });

  it('never retries cancelOrderWs over REST after a mid-flight disconnect', async () => {
    const { regular, pro } = makeFakeVenue({
      onCancelWs: async () => {
        throw new ccxt.NetworkError('connection closed mid-cancel');
      },
    });
    const trading = (await ccxtProviderFactory.create(config)).trading!;
    await trading.fetchOpenOrders('BTC/USDT');
    await flush();

    await expect(trading.cancelOrder('o-1', 'BTC/USDT')).rejects.toBeInstanceOf(ccxt.NetworkError);
    expect(pro.cancelOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.cancelOrder).not.toHaveBeenCalled();
  });

  it('times out a hanging createOrderWs with RequestTimeout, never resends over REST, and lets placeOnce find it', async () => {
    const openOrders: any[] = [];
    const { regular, pro } = makeFakeVenue({
      timeout: 2_000,
      openOrders,
      onCreateWs: (symbol, type, side, amount, price, params) => {
        // Order lands on the exchange book, then the WS reply never arrives.
        openOrders.push({
          id: 'exchange-hung-1',
          clientOrderId: params?.clientOrderId,
          symbol,
          type,
          side,
          amount,
          price,
          status: 'open',
          timestamp: Date.now(),
        });
        return new Promise(() => {});
      },
    });

    const provider = fromServerFactory(ccxtProviderFactory, { kind: 'builtin', allExchanges: () => ['pacifica'] });
    const req = { exchange: 'pacifica', accountId: 'acc-1', market: 'spot' as const, config };

    await provider.account!.orders({ ...req, symbol: 'BTC/USDT', status: 'open' });
    await flush();

    vi.useFakeTimers();
    const placing = placeOnce(provider, req, {
      symbol: 'BTC/USDT',
      side: 'buy',
      type: 'limit',
      amount: 0.25,
      price: 50_000,
      client_order_id: 'cid-hung-1',
    });

    await vi.advanceTimersByTimeAsync(2_500);
    const found = await placing;

    expect(found).toMatchObject({ id: 'exchange-hung-1', client_order_id: 'cid-hung-1', symbol: 'BTC/USDT' });
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.createOrder).not.toHaveBeenCalled();
  });

  it('falls back to the 30 s default deadline when ex.timeout is unset or non-positive on createOrderWs', async () => {
    const { regular, pro } = makeFakeVenue({
      timeout: 0,
      onCreateWs: () => new Promise(() => {}),
    });
    const trading = (await ccxtProviderFactory.create(config)).trading!;
    await trading.fetchOpenOrders('BTC/USDT');
    await flush();

    vi.useFakeTimers();
    let caught: unknown;
    const placed = trading
      .createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000, { clientOrderId: 'cid-default-deadline' })
      .catch((err) => {
        caught = err;
      });

    await vi.advanceTimersByTimeAsync(29_999);
    expect(caught).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await placed;

    expect(caught).toBeInstanceOf(ccxt.RequestTimeout);
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.createOrder).not.toHaveBeenCalled();
  });

  it('times out a hanging cancelOrderWs with RequestTimeout and never falls back to REST', async () => {
    const { regular, pro } = makeFakeVenue({
      timeout: 2_000,
      onCancelWs: () => new Promise(() => {}),
    });
    const trading = (await ccxtProviderFactory.create(config)).trading!;
    await trading.fetchOpenOrders('BTC/USDT');
    await flush();

    vi.useFakeTimers();
    let caught: unknown;
    const canceling = trading.cancelOrder('o-hung-1', 'BTC/USDT').catch((err) => {
      caught = err;
    });

    await vi.advanceTimersByTimeAsync(1_999);
    expect(caught).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await canceling;

    expect(caught).toBeInstanceOf(ccxt.RequestTimeout);
    expect(pro.cancelOrderWs).toHaveBeenCalledTimes(1);
    expect(regular.cancelOrder).not.toHaveBeenCalled();
  });

  it('bounds a hanging WS warm-up login so cooldown runs and a later poll can reconnect', async () => {
    let hang = true;
    const { regular, pro } = makeFakeVenue({
      requireAuth: true,
      onAuthenticate: () => {
        if (hang) return new Promise(() => {});
        const c = pro.client(WS_URL);
        return c.connect().then(() => {
          c.subscriptions.authenticated = true;
          return true;
        });
      },
    });
    const trading = (await ccxtProviderFactory.create(authConfig)).trading!;

    vi.useFakeTimers();
    await trading.fetchOpenOrders('BTC/USDT');
    await vi.advanceTimersByTimeAsync(0);
    expect(pro.authenticate).toHaveBeenCalledTimes(1);

    // While login is hung within the 15 s deadline, duplicate polls do not start another login.
    await vi.advanceTimersByTimeAsync(5_000);
    await trading.fetchOpenOrders('BTC/USDT');
    await vi.advanceTimersByTimeAsync(0);
    expect(pro.authenticate).toHaveBeenCalledTimes(1);

    // Passing the 15 s warm-up deadline triggers cooldown and clears pending.
    await vi.advanceTimersByTimeAsync(10_000);
    hang = false;

    // Immediately after timeout, the 30 s cooldown prevents hammering authenticate().
    await trading.fetchOpenOrders('BTC/USDT');
    await vi.advanceTimersByTimeAsync(0);
    expect(pro.authenticate).toHaveBeenCalledTimes(1);

    // Orders still succeed over REST while the socket is not ready.
    const restOrder = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(restOrder).toMatchObject({ id: 'rest-1' });
    expect(regular.createOrder).toHaveBeenCalledTimes(1);

    // After the 30 s cooldown elapses, the next poll retries authenticate and restores WS orders.
    await vi.advanceTimersByTimeAsync(30_000);
    await trading.fetchOpenOrders('BTC/USDT');
    await vi.advanceTimersByTimeAsync(0);
    expect(pro.authenticate).toHaveBeenCalledTimes(2);

    const wsOrder = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(wsOrder).toMatchObject({ id: 'ws-2' });
    expect(pro.createOrderWs).toHaveBeenCalledTimes(1);
  });

  it('keeps unknown/unchecked exchanges on REST by default for warm-up, createOrder, and cancelOrder', async () => {
    const unknownConfig = { exchangeId: 'futurex', marketType: 'spot', apiKey: 'k', secret: 's' };
    const { regular, pro } = makeFakeVenue({ id: 'futurex' });

    expect(
      canCreateOrderWs(pro, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: {} }, 'spot').ok,
    ).toBe(false);
    expect(canCancelOrderWs(pro, 'BTC/USDT', {}, 'spot').ok).toBe(false);

    // Even if a pro socket is somehow already open on the cache, unknown exchanges stay on REST.
    pro.clients[WS_URL] = makeFakeClient(WS_URL, 1);
    expect(isOrderSocketOpen(pro, 'BTC/USDT', 'spot')).toBe(false);

    const trading = (await ccxtProviderFactory.create(unknownConfig)).trading!;
    await trading.fetchOpenOrders('BTC/USDT');
    await flush();
    expect(pro.client).not.toHaveBeenCalled();

    cacheState.cachedPro = pro;
    const placed = await trading.createOrder('BTC/USDT', 'limit', 'buy', 0.1, 50_000);
    expect(placed).toMatchObject({ id: 'rest-1' });
    expect(regular.createOrder).toHaveBeenCalledTimes(1);
    expect(pro.createOrderWs).not.toHaveBeenCalled();

    const canceled = await trading.cancelOrder('rest-1', 'BTC/USDT');
    expect(canceled).toMatchObject({ info: { via: 'rest' } });
    expect(regular.cancelOrder).toHaveBeenCalledTimes(1);
    expect(pro.cancelOrderWs).not.toHaveBeenCalled();
  });

  it('keeps margin orders strictly off WebSocket even on audited exchanges', () => {
    const proMap = (ccxt as any).pro as Record<string, any>;
    for (const id of ['binance', 'bybit', 'okx', 'kraken'] as const) {
      const ex = new proMap[id]({ ...KEYS });
      expect(
        canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: {} }, 'margin').ok,
        `${id} margin market createOrder should stay on REST`,
      ).toBe(false);
      expect(
        canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: { marginMode: 'cross' } }, 'spot').ok,
        `${id} marginMode param createOrder should stay on REST`,
      ).toBe(false);
      expect(
        canCancelOrderWs(ex, 'BTC/USDT', {}, 'margin').ok,
        `${id} margin market cancelOrder should stay on REST`,
      ).toBe(false);
      expect(
        canCancelOrderWs(ex, 'BTC/USDT', { marginMode: 'cross' }, 'spot').ok,
        `${id} marginMode param cancelOrder should stay on REST`,
      ).toBe(false);
    }
  });

  it('fills sparse Kraken acknowledgments with the exchange-normalized amount and price while preserving explicit ack values and market undefined price', async () => {
    const proMap = (ccxt as any).pro as Record<string, any>;
    const kraken = new proMap.kraken({ ...KEYS });
    kraken.setMarkets([
      {
        ...makeSyntheticMarket('XBT/USD', 'spot', 'BTC/USD'),
        precision: { amount: 0.0001, price: 0.1 },
      },
    ]);
    const privateV2 = 'wss://ws-auth.kraken.com/v2';
    const privateAuth = 'wss://ws-auth.kraken.com';
    const v2Client = makeFakeClient(privateV2, 1);
    const authClient = makeFakeClient(privateAuth, 1);
    authClient.subscriptions.authenticated = true;
    kraken.clients = { [privateV2]: v2Client, [privateAuth]: authClient };

    const sparseAck = vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
      id: 'O-KRAKEN-1',
      symbol: undefined,
      side: undefined,
      type: undefined,
      amount: undefined,
      price: undefined,
    }));
    kraken.createOrderWs = sparseAck;

    const rest = { id: 'kraken', createOrder: vi.fn() };
    cacheState.cachedPro = kraken;
    const krakenConfig = { exchangeId: 'kraken', marketType: 'spot', apiKey: 'k', secret: 's' };

    // Over-precision request: Kraken rounds order_qty and limit_price before sending.
    const expectedRoundedAmount = Number(kraken.amountToPrecision('BTC/USD', 0.123456789));
    const expectedRoundedPrice = Number(kraken.priceToPrecision('BTC/USD', 50_000.123456));
    expect(expectedRoundedAmount).not.toBe(0.123456789);
    expect(expectedRoundedPrice).toBe(50_000.1);
    const roundedOrder = (await createOrderMaybeWs(krakenConfig, rest, {
      symbol: 'BTC/USD',
      type: 'limit',
      side: 'buy',
      amount: 0.123456789,
      price: 50_000.123456,
      params: {},
    })) as Record<string, unknown>;
    expect(roundedOrder).toMatchObject({
      id: 'O-KRAKEN-1',
      symbol: 'BTC/USD',
      amount: expectedRoundedAmount,
      price: 50_000.1,
    });

    // Amount and price already on the precision grid stay unchanged.
    const exactOrder = (await createOrderMaybeWs(krakenConfig, rest, {
      symbol: 'BTC/USD',
      type: 'limit',
      side: 'buy',
      amount: 0.5,
      price: 50_000.1,
      params: {},
    })) as Record<string, unknown>;
    expect(exactOrder).toMatchObject({ id: 'O-KRAKEN-1', symbol: 'BTC/USD', amount: 0.5, price: 50_000.1 });

    // Market order keeps price undefined on sparse ack.
    const marketOrder = (await createOrderMaybeWs(krakenConfig, rest, {
      symbol: 'BTC/USD',
      type: 'market',
      side: 'buy',
      amount: 0.5,
      price: undefined,
      params: {},
    })) as Record<string, unknown>;
    expect(marketOrder).toMatchObject({ id: 'O-KRAKEN-1', symbol: 'BTC/USD', type: 'market', amount: 0.5 });
    expect(marketOrder.price).toBeUndefined();

    // When the exchange acknowledgment already carries amount and price, preserve them.
    sparseAck.mockResolvedValueOnce({
      id: 'O-KRAKEN-2',
      symbol: 'BTC/USD',
      side: 'buy',
      type: 'limit',
      amount: 0.12,
      price: 49_999.5,
    });
    const explicitOrder = (await createOrderMaybeWs(krakenConfig, rest, {
      symbol: 'BTC/USD',
      type: 'limit',
      side: 'buy',
      amount: 0.123456789,
      price: 50_000.123456,
      params: {},
    })) as Record<string, unknown>;
    expect(explicitOrder).toMatchObject({ id: 'O-KRAKEN-2', amount: 0.12, price: 49_999.5 });

    // Invalid or throwing priceToPrecision falls back to the caller's price.
    const origPriceToPrecision = kraken.priceToPrecision.bind(kraken);
    kraken.priceToPrecision = () => '0';
    const nonPositiveFallback = (await createOrderMaybeWs(krakenConfig, rest, {
      symbol: 'BTC/USD',
      type: 'limit',
      side: 'buy',
      amount: 0.5,
      price: 50_000.25,
      params: {},
    })) as Record<string, unknown>;
    expect(nonPositiveFallback.price).toBe(50_000.25);

    kraken.priceToPrecision = () => {
      throw new Error('precision failure');
    };
    const throwingFallback = (await createOrderMaybeWs(krakenConfig, rest, {
      symbol: 'BTC/USD',
      type: 'limit',
      side: 'buy',
      amount: 0.5,
      price: 50_000.25,
      params: {},
    })) as Record<string, unknown>;
    expect(throwingFallback.price).toBe(50_000.25);
    kraken.priceToPrecision = origPriceToPrecision;

    expect(rest.createOrder).not.toHaveBeenCalled();
  });

  it('aborts WS dispatch and falls back to REST without opening a replacement client if Kraken socket closes during loadMarkets/authenticate await, while preserving no-resend after send', async () => {
    const proMap = (ccxt as any).pro as Record<string, any>;
    const privateV2 = 'wss://ws-auth.kraken.com/v2';
    const privateAuth = 'wss://ws-auth.kraken.com';
    const krakenConfig = { exchangeId: 'kraken', marketType: 'spot', apiKey: 'k', secret: 's' };

    const makeStubbedKraken = () => {
      const kraken = new proMap.kraken({ ...KEYS, timeout: 1_000 });
      kraken.setMarkets([
        {
          ...makeSyntheticMarket('XBT/USD', 'spot', 'BTC/USD'),
          precision: { amount: 0.0001, price: 0.1 },
        },
      ]);
      const sentMessages: unknown[] = [];
      const makeRealishClient = (url: string) => {
        const c: any = makeFakeClient(url, 1);
        c.connected = Promise.resolve();
        c.connect = vi.fn(() => c.connected);
        c.future = (hash: string) => {
          if (!c.futures[hash]) {
            let resolveFn!: (v: unknown) => void;
            let rejectFn!: (e: unknown) => void;
            const p: any = new Promise((res, rej) => {
              resolveFn = res;
              rejectFn = rej;
            });
            p.resolve = resolveFn;
            p.reject = rejectFn;
            c.futures[hash] = p;
          }
          return c.futures[hash];
        };
        c.reusableFuture = c.future;
        c.resolve = (result: unknown, hash: string) => {
          const f = c.futures[hash];
          if (f) {
            delete c.futures[hash];
            f.resolve(result);
          }
        };
        c.reject = (err: unknown, hash?: string) => {
          if (hash !== undefined) {
            const f = c.futures[hash];
            if (f) {
              delete c.futures[hash];
              f.reject(err);
            }
          }
        };
        c.send = vi.fn(async (msg: unknown) => {
          sentMessages.push(msg);
        });
        c.onError = vi.fn();
        return c;
      };
      const v2Client = makeRealishClient(privateV2);
      const authClient = makeRealishClient(privateAuth);
      // Expired token forces kraken.authenticate() to await privatePostGetWebSocketsToken().
      authClient.subscriptions.authenticated = { token: 'old-tok', start: 0, expires: 1 };
      kraken.clients = { [privateV2]: v2Client, [privateAuth]: authClient };

      let replacementClientsCreated = 0;
      const origClient = kraken.client.bind(kraken);
      kraken.client = (url: string) => {
        const existed = url in kraken.clients;
        const c = origClient(url);
        if (!existed) {
          if (url === privateV2) replacementClientsCreated += 1;
          c.connect = vi.fn(() => new Promise(() => {}));
        }
        return c;
      };

      return { kraken, v2Client, authClient, sentMessages, getReplacements: () => replacementClientsCreated };
    };

    // Case 1: socket closes during authenticate() token refresh await -> 0 replacement clients, REST fallback.
    {
      const { kraken, v2Client, sentMessages, getReplacements } = makeStubbedKraken();
      kraken.privatePostGetWebSocketsToken = vi.fn(async () => {
        // Simulate onClose removing the privateV2 client while awaiting token refresh.
        delete kraken.clients[privateV2];
        return { error: [], result: { token: 'fresh-tok', expires: 900 } };
      });
      const rest = {
        id: 'kraken',
        createOrder: vi.fn(async () => ({ id: 'rest-after-close-auth', symbol: 'BTC/USD', status: 'open' })),
      };
      cacheState.cachedPro = kraken;

      const placed = await createOrderMaybeWs(krakenConfig, rest, {
        symbol: 'BTC/USD',
        type: 'limit',
        side: 'buy',
        amount: 0.1,
        price: 50_000,
        params: {},
      });

      expect(placed).toMatchObject({ id: 'rest-after-close-auth' });
      expect(getReplacements()).toBe(0);
      expect(kraken.clients[privateV2]).toBeUndefined();
      expect(v2Client.send).not.toHaveBeenCalled();
      expect(sentMessages).toHaveLength(0);
      expect(rest.createOrder).toHaveBeenCalledTimes(1);
    }

    // Case 2: socket closes during loadMarkets() await while an unrelated background client() call runs concurrently.
    {
      const { kraken, v2Client, sentMessages, getReplacements } = makeStubbedKraken();
      kraken.markets = undefined;
      const origLoadMarkets = kraken.loadMarkets.bind(kraken);
      let releaseLoadMarkets!: () => void;
      const loadMarketsGate = new Promise<void>((resolve) => {
        releaseLoadMarkets = resolve;
      });
      kraken.loadMarkets = vi.fn(async () => {
        await loadMarketsGate;
        delete kraken.clients[privateV2];
        kraken.setMarkets([
          {
            ...makeSyntheticMarket('XBT/USD', 'spot', 'BTC/USD'),
            precision: { amount: 0.0001, price: 0.1 },
          },
        ]);
        return kraken.markets;
      });
      kraken.privatePostGetWebSocketsToken = vi.fn(async () => ({
        error: [],
        result: { token: 'fresh-tok', expires: 900 },
      }));
      const rest = {
        id: 'kraken',
        createOrder: vi.fn(async () => ({ id: 'rest-after-close-markets', symbol: 'BTC/USD', status: 'open' })),
        cancelOrder: vi.fn(async () => ({ id: 'o-1', symbol: 'BTC/USD', status: 'canceled' })),
      };
      cacheState.cachedPro = kraken;

      const placing = createOrderMaybeWs(krakenConfig, rest, {
        symbol: 'BTC/USD',
        type: 'limit',
        side: 'buy',
        amount: 0.1,
        price: 50_000,
        params: {},
      });
      await flush();

      // Unrelated call outside the order's async context on the same pro instance stays unblocked.
      const bgClient = kraken.client('wss://ws.kraken.com/v2');
      expect(bgClient).toBeDefined();

      releaseLoadMarkets();
      const placed = await placing;

      expect(placed).toMatchObject({ id: 'rest-after-close-markets' });
      expect(getReplacements()).toBe(0);
      expect(kraken.clients[privateV2]).toBeUndefined();
      expect(v2Client.send).not.toHaveBeenCalled();
      expect(sentMessages).toHaveLength(0);
      expect(rest.createOrder).toHaveBeenCalledTimes(1);
      expect(kraken.clients['wss://ws.kraken.com/v2']).toBe(bgClient);
      kraken.loadMarkets = origLoadMarkets;
    }

    // Case 3: cancelOrderWs also falls back to REST with 0 replacement clients when socket closes in place (readyState = 3) during authenticate().
    {
      const { kraken, v2Client, getReplacements } = makeStubbedKraken();
      kraken.privatePostGetWebSocketsToken = vi.fn(async () => {
        v2Client.connection.readyState = 3;
        return { error: [], result: { token: 'fresh-tok', expires: 900 } };
      });
      const rest = {
        id: 'kraken',
        cancelOrder: vi.fn(async () => ({ id: 'o-cancel-1', symbol: 'BTC/USD', status: 'canceled' })),
      };
      cacheState.cachedPro = kraken;

      const canceled = await cancelOrderMaybeWs(krakenConfig, rest, 'o-cancel-1', 'BTC/USD');
      expect(canceled).toMatchObject({ id: 'o-cancel-1', status: 'canceled' });
      expect(getReplacements()).toBe(0);
      expect(v2Client.send).not.toHaveBeenCalled();
      expect(rest.cancelOrder).toHaveBeenCalledTimes(1);
    }

    // Case 4: auth-on-target-url exchange (OKX) closes during loadMarkets() before authenticate() calls client(url).
    {
      const okxUrl = 'wss://ws.okx.com:443/ws/v5/private';
      const okx = new proMap.okx({ ...KEYS, timeout: 1_000 });
      const okxClient = makeFakeClient(okxUrl, 1);
      okxClient.subscriptions.authenticated = true;
      okx.clients = { [okxUrl]: okxClient };
      okx.markets = undefined;
      let okxReplacements = 0;
      const origOkxClient = okx.client.bind(okx);
      okx.client = (url: string) => {
        const existed = url in okx.clients;
        const c = origOkxClient(url);
        if (!existed) {
          okxReplacements += 1;
          c.connect = vi.fn(() => new Promise(() => {}));
        }
        return c;
      };
      okx.loadMarkets = vi.fn(async () => {
        delete okx.clients[okxUrl];
        okx.setMarkets(structuredClone(MARKETS.okx));
        return okx.markets;
      });
      const rest = {
        id: 'okx',
        createOrder: vi.fn(async () => ({ id: 'okx-rest-fallback', symbol: 'BTC/USDT:USDT', status: 'open' })),
      };
      cacheState.cachedPro = okx;

      const placed = await createOrderMaybeWs(
        { exchangeId: 'okx', marketType: 'futures', apiKey: 'k', secret: 's' },
        rest,
        { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'buy', amount: 1, price: 50_000, params: {} },
      );

      expect(placed).toMatchObject({ id: 'okx-rest-fallback' });
      expect(okxReplacements).toBe(0);
      expect(okx.clients[okxUrl]).toBeUndefined();
      expect(rest.createOrder).toHaveBeenCalledTimes(1);
    }

    // Case 5: socket stays open through authenticate(), watch dispatches, then reply times out -> RequestTimeout, NO REST resend.
    {
      const { kraken, v2Client, sentMessages, getReplacements } = makeStubbedKraken();
      const { send } = v2Client; // the server wraps it
      kraken.privatePostGetWebSocketsToken = vi.fn(async () => ({
        error: [],
        result: { token: 'fresh-tok', expires: 900 },
      }));
      const rest = {
        id: 'kraken',
        createOrder: vi.fn(async () => ({ id: 'must-not-resend', symbol: 'BTC/USD', status: 'open' })),
      };
      cacheState.cachedPro = kraken;

      vi.useFakeTimers();
      let caught: unknown;
      const placing = createOrderMaybeWs(krakenConfig, rest, {
        symbol: 'BTC/USD',
        type: 'limit',
        side: 'buy',
        amount: 0.1,
        price: 50_000,
        params: {},
      }).catch((err) => {
        caught = err;
      });

      await vi.advanceTimersByTimeAsync(1_000);
      await placing;

      expect(caught).toBeInstanceOf(ccxt.RequestTimeout);
      expect(getReplacements()).toBe(0);
      expect(send).toHaveBeenCalledTimes(1);
      expect(sentMessages).toHaveLength(1);
      expect(rest.createOrder).not.toHaveBeenCalled();
    }
  });
});

describe('a socket that closes between the watch call and the write (#512)', () => {
  const URL = 'wss://ws.pacifica.fi/ws';
  const config = { exchangeId: 'pacifica', marketType: 'spot', apiKey: 'k', secret: 's' };
  const order = { symbol: 'BTC/USD', type: 'limit', side: 'buy', amount: 0.1, price: 50_000, params: {} };

  /** A real ccxt exchange with a real ccxt client. Only the network socket is made up. */
  const makeVenue = (opts: { auth?: boolean } = {}) => {
    const pro = new (ccxt as any).pro.pacifica({ ...KEYS, timeout: 1_000 });
    pro.urls.api.ws.public = URL;
    const send = vi.fn((_message: string, _options?: unknown, done?: () => void) => done?.());
    const socket = { readyState: 1, send, close: vi.fn() };
    const client = pro.client(URL);
    client.startedConnecting = true;
    client.connection = socket;
    client.connected.resolve(URL);
    // The queue in front of the write opens when the test says so.
    let openQueue!: () => void;
    const queue = new Promise<void>((resolve) => {
      openQueue = resolve;
    });
    client.throttle = vi.fn(() => queue);
    const placeWs = (id: string) => pro.watch(URL, id, { id }, id);
    pro.createOrderWs = vi.fn(async () => {
      if (opts.auth) void pro.watch(URL, 'authenticated', { id: 'login' }, 'authenticated');
      return placeWs('order-1');
    });
    pro.cancelOrderWs = vi.fn(async () => placeWs('cancel-1'));
    const rest = {
      id: 'pacifica',
      createOrder: vi.fn(async () => ({ id: 'rest-1', symbol: 'BTC/USD', status: 'open' })),
      cancelOrder: vi.fn(async () => ({ id: 'o-1', symbol: 'BTC/USD', status: 'canceled' })),
    };
    cacheState.cachedPro = pro;
    const written = () => socket.send.mock.calls.map(([message]) => JSON.parse(message).id);
    const close = () => {
      socket.readyState = 3;
      client.onClose({ code: 1006 });
    };
    const waitUntilQueued = (calls = 1) => vi.waitFor(() => expect(client.throttle).toHaveBeenCalledTimes(calls));
    return { pro, client, socket, rest, openQueue, written, close, waitUntilQueued };
  };

  it('places the order over REST once when the close event comes before the write', async () => {
    const { rest, openQueue, written, close, waitUntilQueued } = makeVenue();
    const placing = createOrderMaybeWs(config, rest, order);
    await waitUntilQueued();
    close();
    expect(await placing).toMatchObject({ id: 'rest-1' });

    // ccxt still gets to the write afterwards.
    openQueue();
    await flush();
    expect(written()).toEqual([]);
    expect(rest.createOrder).toHaveBeenCalledTimes(1);
  });

  it('places the order over REST once when only the write notices the closed socket', async () => {
    const { rest, socket, openQueue, written, waitUntilQueued } = makeVenue();
    const placing = createOrderMaybeWs(config, rest, order);
    await waitUntilQueued();
    socket.readyState = 2;
    openQueue();
    expect(await placing).toMatchObject({ id: 'rest-1' });
    expect(written()).toEqual([]);
    expect(rest.createOrder).toHaveBeenCalledTimes(1);
  });

  it('cancels over REST once in the same situation', async () => {
    const { rest, openQueue, written, close, waitUntilQueued } = makeVenue();
    const canceling = cancelOrderMaybeWs(config, rest, 'o-1', 'BTC/USD');
    await waitUntilQueued();
    close();
    expect(await canceling).toMatchObject({ id: 'o-1', status: 'canceled' });
    openQueue();
    await flush();
    expect(written()).toEqual([]);
    expect(rest.cancelOrder).toHaveBeenCalledTimes(1);
  });

  it('never places the order over REST once it is written', async () => {
    const { rest, openQueue, written, close } = makeVenue();
    const placing = createOrderMaybeWs(config, rest, order);
    openQueue();
    await vi.waitFor(() => expect(written()).toEqual(['order-1']));
    close();
    await expect(placing).rejects.toBeInstanceOf(ccxt.NetworkError);
    expect(rest.createOrder).not.toHaveBeenCalled();
  });

  it('does not take a login message for the order', async () => {
    const { rest, client, openQueue, written, close, waitUntilQueued } = makeVenue({ auth: true });
    let openOrderQueue!: () => void;
    const orderQueue = new Promise<void>((resolve) => {
      openOrderQueue = resolve;
    });
    const loginQueue = client.throttle;
    client.throttle = vi.fn(() => (client.throttle.mock.calls.length === 1 ? loginQueue() : orderQueue));
    const placing = createOrderMaybeWs(config, rest, order);
    await waitUntilQueued(2);
    client.futures.authenticated.catch(() => undefined);
    openQueue();
    await vi.waitFor(() => expect(written()).toEqual(['login']));
    close();
    expect(await placing).toMatchObject({ id: 'rest-1' });
    openOrderQueue();
    await flush();
    expect(written()).toEqual(['login']);
    expect(rest.createOrder).toHaveBeenCalledTimes(1);
  });

  it('keeps a healthy socket when it refuses one write', async () => {
    const pro = new (ccxt as any).pro.bitvavo({ ...KEYS, timeout: 1_000 });
    const url = pro.urls.api.ws;
    const send = vi.fn((_m: string, _o?: unknown, done?: () => void) => done?.());
    const client = pro.client(url);
    client.startedConnecting = true;
    client.connection = { readyState: 1, send, close: vi.fn() };
    client.connected.resolve(url);
    client.subscriptions.authenticated = true;
    let openQueue!: () => void;
    const queue = new Promise<void>((resolve) => (openQueue = resolve));
    client.throttle = vi.fn(() => queue);
    pro.createOrderWs = vi.fn(async () => pro.watch(url, 'order-1', { id: 'order-1' }, 'order-1'));
    cacheState.cachedPro = pro;
    const rest = { id: 'bitvavo', createOrder: vi.fn(async () => ({ id: 'rest-1' })) };
    const placing = createOrderMaybeWs({ ...config, exchangeId: 'bitvavo' }, rest, order);
    await vi.waitFor(() => expect(client.throttle).toHaveBeenCalled());
    let failed: unknown;
    client.future('other-order').catch((err: unknown) => (failed = err));
    // The login is being renewed: the socket is open, but not ready for orders.
    delete client.subscriptions.authenticated;
    openQueue();
    expect(await placing).toMatchObject({ id: 'rest-1' });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(failed).toBeUndefined();
  });

  it('keeps orders on one socket apart', async () => {
    const { pro, rest, client, openQueue, written, close, waitUntilQueued } = makeVenue();
    let openSecond!: () => void;
    const secondQueue = new Promise<void>((resolve) => {
      openSecond = resolve;
    });
    const firstQueue = client.throttle;
    client.throttle = vi.fn(() => (client.throttle.mock.calls.length === 1 ? firstQueue() : secondQueue));
    let seq = 0;
    pro.createOrderWs = vi.fn(async () => {
      const id = `order-${++seq}`;
      return pro.watch(URL, id, { id }, id);
    });
    const first = createOrderMaybeWs(config, rest, order).catch((err) => err);
    const second = createOrderMaybeWs(config, rest, order);
    await waitUntilQueued(2);
    openQueue();
    await vi.waitFor(() => expect(written()).toEqual(['order-1']));
    close();
    expect(await first).toBeInstanceOf(ccxt.NetworkError);
    expect(await second).toMatchObject({ id: 'rest-1' });
    openSecond();
    await flush();
    expect(written()).toEqual(['order-1']);
    expect(rest.createOrder).toHaveBeenCalledTimes(1);
  });

  it('does not write a queued order after the call has timed out', async () => {
    const { pro, rest, client, openQueue, written, waitUntilQueued } = makeVenue();
    pro.timeout = 20;
    const placing = createOrderMaybeWs(config, rest, order).catch((err) => err);
    await waitUntilQueued();
    expect(await placing).toBeInstanceOf(ccxt.RequestTimeout);
    openQueue();
    await flush();
    expect(written()).toEqual([]);
    expect(rest.createOrder).not.toHaveBeenCalled();

    // Other messages still go out on this socket.
    await client.send({ id: 'ping' });
    expect(written()).toEqual(['ping']);
  });

  it('treats a write it cannot assign to an order as sent', async () => {
    const { rest, client, written, close, waitUntilQueued } = makeVenue();
    const placing = createOrderMaybeWs(config, rest, order);
    await waitUntilQueued();
    await client.send({ id: 'unknown' });
    expect(written()).toEqual(['unknown']);
    close();
    await expect(placing).rejects.toBeInstanceOf(ccxt.NetworkError);
    expect(rest.createOrder).not.toHaveBeenCalled();
  });
});

describe('real ccxt.pro per-exchange parameter compatibility and socket URL audit', () => {
  const proMap = (ccxt as any).pro as Record<string, any>;

  it('accounts for every ccxt.pro exchange advertising createOrderWs', () => {
    const withWs = Object.keys(proMap).filter(
      (id) => typeof proMap[id] === 'function' && id !== 'Exchange' && new proMap[id]({}).has?.createOrderWs === true,
    );
    expect(withWs.length).toBeGreaterThanOrEqual(20);
    for (const id of withWs) {
      const ex = new proMap[id]({ ...KEYS });
      const check = canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: {} }, 'spot');
      if (id === 'binanceus' || id === 'cex') {
        expect(check.ok, `${id} should stay on REST`).toBe(false);
      } else {
        expect(check.ok, `${id} should accept a plain spot limit order over WS`).toBe(true);
      }
    }
  });

  it('binance: translates clientOrderId to newClientOrderId without leaking unknown params, and sends triggers/postOnly over REST', async () => {
    const ex = new proMap.binance({ ...KEYS });
    ex.setMarkets(structuredClone(MARKETS.binance));

    // Plain spot order with clientOrderId produces ZERO leaked ccxt keys in signed WS params.
    const spotCheck = canCreateOrderWs(ex, {
      symbol: 'BTC/USDT',
      type: 'limit',
      side: 'buy',
      price: 50_000,
      params: { clientOrderId: 'cid-binance-1', timeInForce: 'GTC' },
    });
    expect(spotCheck).toEqual({ ok: true, params: { newClientOrderId: 'cid-binance-1', timeInForce: 'GTC' } });

    let sentUrl = '';
    let sentMsg: any;
    ex.watch = async (url: string, _hash: string, msg: any) => {
      sentUrl = url;
      sentMsg = msg;
      return { id: '1', symbol: 'BTC/USDT', status: 'open' };
    };
    await ex.createOrderWs('BTC/USDT', 'limit', 'buy', 0.01, 50_000, spotCheck.ok ? spotCheck.params : {});
    expect(sentUrl).toBe('wss://ws-api.binance.com:443/ws-api/v3');
    expect(sentMsg.params.newClientOrderId).toBe('cid-binance-1');
    expect(sentMsg.params.clientOrderId).toBeUndefined();

    // isOrderSocketOpen checks the exact same ws-api URL for spot, linear, and inverse.
    ex.clients = { [sentUrl]: makeFakeClient(sentUrl, 1) };
    expect(isOrderSocketOpen(ex, 'BTC/USDT', 'spot')).toBe(true);
    expect(isOrderSocketOpen(ex, 'BTC/USDT:USDT', 'futures')).toBe(false);

    // Linear plain reduceOnly -> WS; postOnly, triggers, spot reduceOnly -> REST.
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'sell', price: 50_000, params: { reduceOnly: true, clientOrderId: 'c2' } }).ok).toBe(true);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: { postOnly: true } }).ok).toBe(false);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'sell', price: 50_000, params: { reduceOnly: true } }).ok).toBe(false);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'market', side: 'sell', price: undefined, params: { stopLossPrice: 45_000 } }).ok).toBe(false);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USD:BTC', type: 'market', side: 'sell', price: undefined, params: { stopLossPrice: 45_000 } }).ok).toBe(false);

    // Cancel: linear trigger -> WS; inverse/spot trigger or missing symbol -> REST.
    expect(canCancelOrderWs(ex, 'BTC/USDT:USDT', { trigger: true }).ok).toBe(true);
    expect(canCancelOrderWs(ex, 'BTC/USD:BTC', { trigger: true }).ok).toBe(false);
    expect(canCancelOrderWs(ex, 'BTC/USDT', { trigger: true }).ok).toBe(false);
    expect(canCancelOrderWs(ex, undefined, {}).ok).toBe(false);
  });

  it('binanceus and cex stay on REST due to ccxt WS limitations', () => {
    const binanceus = new proMap.binanceus({ ...KEYS });
    expect(canCreateOrderWs(binanceus, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: {} }).ok).toBe(false);
    expect(canCancelOrderWs(binanceus, 'BTC/USDT', {}).ok).toBe(false);
    expect(isOrderSocketOpen(binanceus, 'BTC/USDT', 'spot')).toBe(false);

    const cex = new proMap.cex({ ...KEYS });
    expect(canCreateOrderWs(cex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: {} }).ok).toBe(false);
    expect(canCancelOrderWs(cex, 'BTC/USDT', {}).ok).toBe(false);
    expect(isOrderSocketOpen(cex, 'BTC/USDT', 'spot')).toBe(false);
  });

  it('bybit / bybiteu / bybitid: supports triggers, attached TP/SL, and reduceOnly over WS; omits OCO/trailing and orderFilter cancels to REST', () => {
    for (const [id, expectedUrl] of [
      ['bybit', 'wss://stream.bybit.com/v5/trade'],
      ['bybiteu', 'wss://stream.bybit.eu/v5/trade'],
      ['bybitid', 'wss://stream.bybit.id/v5/trade'],
    ] as const) {
      const ex = new proMap[id]({ ...KEYS });
      ex.setMarkets(structuredClone(MARKETS.bybit));
      const c = makeFakeClient(expectedUrl, 1);
      c.subscriptions.authenticated = true;
      ex.clients = { [expectedUrl]: c };
      expect(isOrderSocketOpen(ex, 'BTC/USDT:USDT', 'futures')).toBe(true);

      expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'buy', price: 50_000, params: { reduceOnly: true, postOnly: true } }).ok).toBe(true);
      expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'market', side: 'buy', price: undefined, params: { triggerPrice: 55_000, triggerDirection: 'ascending' } }).ok).toBe(true);
      expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'buy', price: 50_000, params: { takeProfit: { triggerPrice: 60_000 }, stopLoss: { triggerPrice: 40_000 } } }).ok).toBe(true);
      expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'buy', price: 50_000, params: { stopLossPrice: 40_000, takeProfitPrice: 60_000 } }).ok).toBe(false);
      expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'buy', price: 50_000, params: { trailingStop: 100 } }).ok).toBe(false);

      expect(canCancelOrderWs(ex, 'BTC/USDT', {}).ok).toBe(true);
      expect(canCancelOrderWs(ex, 'BTC/USDT', { trigger: true }).ok).toBe(false);
      expect(canCancelOrderWs(ex, 'BTC/USDT', { orderFilter: 'tpslOrder' }).ok).toBe(false);
      expect(canCancelOrderWs(ex, undefined, {}).ok).toBe(false);
    }
  });

  it('okx / myokx / okxus: supports plain + attached TP/SL over WS; routes triggers and trigger cancels over REST', () => {
    for (const [id, expectedUrl] of [
      ['okx', 'wss://ws.okx.com:443/ws/v5/private'],
      ['myokx', 'wss://wseea.okx.com:443/ws/v5/private'],
      ['okxus', 'wss://wsus.okx.com:443/ws/v5/private'],
    ] as const) {
      const ex = new proMap[id]({ ...KEYS });
      ex.setMarkets(structuredClone(MARKETS.okx));
      const c = makeFakeClient(expectedUrl, 1);
      c.subscriptions.authenticated = true;
      ex.clients = { [expectedUrl]: c };
      expect(isOrderSocketOpen(ex, 'BTC/USDT:USDT', 'futures')).toBe(true);

      expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'buy', price: 50_000, params: { reduceOnly: true, takeProfit: { triggerPrice: 60_000 }, stopLoss: { triggerPrice: 40_000 } } }).ok).toBe(true);
      expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'market', side: 'buy', price: undefined, params: { triggerPrice: 55_000 } }).ok).toBe(false);
      expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'market', side: 'sell', price: undefined, params: { stopLossPrice: 45_000 } }).ok).toBe(false);

      expect(canCancelOrderWs(ex, 'BTC/USDT:USDT', {}).ok).toBe(true);
      expect(canCancelOrderWs(ex, 'BTC/USDT:USDT', { trigger: true }).ok).toBe(false);
    }
  });

  it('gate / gateeu: routes plain orders over WS without mutating caller params, and triggers/trigger-cancels over REST', async () => {
    const ex = new proMap.gate({ ...KEYS });
    ex.setMarkets(structuredClone(MARKETS.gate));
    const spotUrl = 'wss://api.gateio.ws/ws/v4/';
    const swapUrl = 'wss://fx-ws.gateio.ws/v4/ws/usdt';
    const spotClient = makeFakeClient(spotUrl, 1);
    spotClient.subscriptions.authenticated = true;
    const swapClient = makeFakeClient(swapUrl, 1);
    swapClient.subscriptions.authenticated = true;
    ex.clients = { [spotUrl]: spotClient, [swapUrl]: swapClient };

    expect(isOrderSocketOpen(ex, 'BTC/USDT', 'spot')).toBe(true);
    expect(isOrderSocketOpen(ex, 'BTC/USDT:USDT', 'futures')).toBe(true);

    const callerParams = { clientOrderId: 'gate-cid-1', postOnly: true };
    const check = canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: callerParams });
    expect(check.ok).toBe(true);
    ex.authenticate = async () => true;
    ex.watch = async () => ({ id: 'g1', status: 'open' });
    await ex.createOrderWs('BTC/USDT', 'limit', 'buy', 1, 50_000, check.ok ? check.params : {});
    // gate.createOrderWs mutates params.textIsRequired; callerParams stays untouched.
    expect((callerParams as Record<string, unknown>).textIsRequired).toBeUndefined();

    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'market', side: 'sell', price: undefined, params: { stopLossPrice: 45_000 } }).ok).toBe(false);
    expect(canCancelOrderWs(ex, 'BTC/USDT:USDT', {}).ok).toBe(true);
    expect(canCancelOrderWs(ex, 'BTC/USDT:USDT', { trigger: true }).ok).toBe(false);

    const gateeu = new proMap.gateeu({ ...KEYS });
    const euSpot = 'wss://api.gateeu.com/ws/v4/';
    const euClient = makeFakeClient(euSpot, 1);
    euClient.subscriptions.authenticated = true;
    gateeu.clients = { [euSpot]: euClient };
    expect(isOrderSocketOpen(gateeu, 'BTC/USDT', 'spot')).toBe(true);
  });

  it('kraken: strips symbol for cancelOrderWs so ccxt does not throw NotSupported, and routes unsupported params to REST', async () => {
    const ex = new proMap.kraken({ ...KEYS });
    ex.setMarkets([makeSyntheticMarket('XXBTZUSDT', 'spot')]);
    const v2Url = 'wss://ws-auth.kraken.com/v2';
    const authUrl = 'wss://ws-auth.kraken.com';
    const authClient = makeFakeClient(authUrl, 1);
    authClient.subscriptions.authenticated = { token: 'tok', start: Math.floor(Date.now() / 1000), expires: 900 };
    ex.clients = { [v2Url]: makeFakeClient(v2Url, 1), [authUrl]: authClient };
    expect(isOrderSocketOpen(ex, 'BTC/USDT', 'spot')).toBe(true);

    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: { postOnly: true, reduceOnly: true, stopLossPrice: 45_000 } }).ok).toBe(true);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: { triggerPrice: 45_000 } }).ok).toBe(false);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: { takeProfit: { triggerPrice: 60_000 }, stopLoss: { triggerPrice: 40_000 } } }).ok).toBe(false);

    const cancelCheck = canCancelOrderWs(ex, 'BTC/USDT', {});
    expect(cancelCheck).toEqual({ ok: true, symbol: undefined, params: {} });
    let watchedUrl = '';
    ex.watch = async (url: string) => {
      watchedUrl = url;
      return { id: 'k1', status: 'canceled' };
    };
    await ex.cancelOrderWs('k1', cancelCheck.ok ? cancelCheck.symbol : 'BTC/USDT');
    expect(watchedUrl).toBe(v2Url);
    expect(canCancelOrderWs(ex, 'BTC/USDT', { clientOrderId: 'cid' }).ok).toBe(false);
  });

  it('poloniex: allows plain spot orders/cancels over WS, routes swap, postOnly, reduceOnly, and triggers over REST', () => {
    const ex = new proMap.poloniex({ ...KEYS });
    ex.setMarkets([makeSyntheticMarket('BTC_USDT', 'spot'), makeSyntheticMarket('BTC_USDT_PERP', 'linear')]);
    const url = 'wss://ws.poloniex.com/ws/private';
    const c = makeFakeClient(url, 1);
    c.subscriptions.authenticated = true;
    ex.clients = { [url]: c };
    expect(isOrderSocketOpen(ex, 'BTC/USDT', 'spot')).toBe(true);

    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: { clientOrderId: 'p1', timeInForce: 'IOC' } }).ok).toBe(true);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: { postOnly: true } }).ok).toBe(false);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'sell', price: 50_000, params: { reduceOnly: true } }).ok).toBe(false);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT', type: 'limit', side: 'sell', price: 44_900, params: { triggerPrice: 45_000 } }).ok).toBe(false);
    expect(canCreateOrderWs(ex, { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'buy', price: 50_000, params: {} }, 'futures').ok).toBe(false);

    expect(canCancelOrderWs(ex, 'BTC/USDT', {}, 'spot').ok).toBe(true);
    expect(canCancelOrderWs(ex, 'BTC/USDT', { trigger: true }, 'spot').ok).toBe(false);
    expect(canCancelOrderWs(ex, 'BTC/USDT:USDT', {}, 'futures').ok).toBe(false);
  });

  it('hyperliquid, bitvavo, bit2me, coinbaseinternational, cryptocom, hitbtc/bequant, lighter, nado, pacifica: verified URLs & parameter limits', () => {
    const hl = new proMap.hyperliquid({ ...KEYS, options: { builderFee: false, refSet: true } });
    hl.setMarkets(structuredClone(MARKETS.hyperliquid));
    hl.clients = { 'wss://api.hyperliquid.xyz/ws': makeFakeClient('wss://api.hyperliquid.xyz/ws', 1) };
    expect(isOrderSocketOpen(hl, 'BTC/USDC:USDC', 'futures')).toBe(true);
    expect(canCreateOrderWs(hl, { symbol: 'BTC/USDC:USDC', type: 'limit', side: 'buy', price: 50_000, params: { reduceOnly: true, takeProfit: { triggerPrice: 60_000 }, stopLoss: { triggerPrice: 40_000 } } }).ok).toBe(true);
    expect(canCreateOrderWs(hl, { symbol: 'BTC/USDC:USDC', type: 'market', side: 'buy', price: 50_000, params: { trailingPercent: 1 } }).ok).toBe(false);
    expect(canCancelOrderWs(hl, 'BTC/USDC:USDC', {}).ok).toBe(true);
    expect(canCancelOrderWs(hl, 'BTC/USDC:USDC', { twap: true }).ok).toBe(false);

    const bitvavo = new proMap.bitvavo({ ...KEYS });
    const bvClient = makeFakeClient('wss://ws.bitvavo.com/v2', 1);
    bvClient.subscriptions.authenticated = true;
    bitvavo.clients = { 'wss://ws.bitvavo.com/v2': bvClient };
    expect(isOrderSocketOpen(bitvavo, 'BTC/EUR', 'spot')).toBe(true);
    expect(canCreateOrderWs(bitvavo, { symbol: 'BTC/EUR', type: 'limit', side: 'buy', price: 50_000, params: { postOnly: true, stopLossPrice: 45_000 } }).ok).toBe(true);
    expect(canCancelOrderWs(bitvavo, 'BTC/EUR', {}).ok).toBe(true);
    expect(canCancelOrderWs(bitvavo, undefined, {}).ok).toBe(false);

    const bit2me = new proMap.bit2me({ ...KEYS });
    const b2mClient = makeFakeClient('wss://ws.bit2me.com/v1/trading', 1);
    b2mClient.subscriptions.authenticated = true;
    bit2me.clients = { 'wss://ws.bit2me.com/v1/trading': b2mClient };
    expect(isOrderSocketOpen(bit2me, 'BTC/USDT', 'spot')).toBe(true);
    expect(canCreateOrderWs(bit2me, { symbol: 'BTC/USDT', type: 'limit', side: 'sell', price: 45_000, params: { stopLossPrice: 44_000, takeProfitPrice: 55_000 } }).ok).toBe(false);

    const cbi = new proMap.coinbaseinternational({ ...KEYS });
    const cbiClient = makeFakeClient('wss://drb.coinbase.com/ws/api/v2', 1);
    cbiClient.subscriptions.authenticated = true;
    cbi.clients = { 'wss://drb.coinbase.com/ws/api/v2': cbiClient };
    expect(isOrderSocketOpen(cbi, 'BTC/USDC:USDC', 'futures')).toBe(true);
    expect(canCreateOrderWs(cbi, { symbol: 'BTC/USDC:USDC', type: 'limit', side: 'sell', price: 44_900, params: { triggerPrice: 45_000, reduceOnly: true, postOnly: true } }).ok).toBe(true);
    expect(canCreateOrderWs(cbi, { symbol: 'BTC/USDC:USDC', type: 'market', side: 'sell', price: undefined, params: { stopLossPrice: 45_000 } }).ok).toBe(false);

    const cryptocom = new proMap.cryptocom({ ...KEYS });
    const ccClient = makeFakeClient('wss://stream.crypto.com/exchange/v1/user', 1);
    ccClient.subscriptions.authenticated = true;
    cryptocom.clients = { 'wss://stream.crypto.com/exchange/v1/user': ccClient };
    expect(isOrderSocketOpen(cryptocom, 'BTC/USDT', 'spot')).toBe(true);
    expect(canCreateOrderWs(cryptocom, { symbol: 'BTC/USDT', type: 'limit', side: 'buy', price: 50_000, params: { postOnly: true, triggerPrice: 49_000 } }).ok).toBe(true);

    for (const [id, url] of [
      ['hitbtc', 'wss://api.hitbtc.com/api/3/ws/trading'],
      ['bequant', 'wss://api.bequant.io/api/3/ws/trading'],
    ] as const) {
      const h = new proMap[id]({ ...KEYS });
      const hc = makeFakeClient(url, 1);
      hc.subscriptions.authenticated = true;
      h.clients = { [url]: hc };
      expect(isOrderSocketOpen(h, 'BTC/USDT', 'spot')).toBe(true);
      expect(canCreateOrderWs(h, { symbol: 'BTC/USDT:USDT', type: 'limit', side: 'sell', price: 50_000, params: { reduceOnly: true, triggerPrice: 51_000 } }).ok).toBe(true);
      expect(canCreateOrderWs(h, { symbol: 'BTC/USDT', type: 'market', side: 'sell', price: undefined, params: { stopLossPrice: 45_000 } }).ok).toBe(false);
    }

    const lighter = new proMap.lighter({ ...KEYS });
    lighter.clients = { 'wss://mainnet.zklighter.elliot.ai/stream': makeFakeClient('wss://mainnet.zklighter.elliot.ai/stream', 1) };
    expect(isOrderSocketOpen(lighter, 'BTC/USDC:USDC', 'futures')).toBe(true);
    expect(canCreateOrderWs(lighter, { symbol: 'BTC/USDC:USDC', type: 'limit', side: 'buy', price: 50_000, params: { reduceOnly: true, stopLossPrice: 45_000 } }).ok).toBe(true);
    expect(canCancelOrderWs(lighter, 'BTC/USDC:USDC', {}).ok).toBe(true);
    expect(canCancelOrderWs(lighter, undefined, {}).ok).toBe(false);

    const nado = new proMap.nado({ ...KEYS });
    nado.clients = { 'wss://gateway.prod.nado.xyz/ws/v2': makeFakeClient('wss://gateway.prod.nado.xyz/ws/v2', 1) };
    expect(isOrderSocketOpen(nado, 'BTC/USDC:USDC', 'futures')).toBe(true);
    expect(canCreateOrderWs(nado, { symbol: 'BTC/USDC:USDC', type: 'limit', side: 'buy', price: 50_000, params: { reduceOnly: true } }).ok).toBe(true);
    expect(canCreateOrderWs(nado, { symbol: 'BTC/USDC:USDC', type: 'limit', side: 'sell', price: 44_900, params: { triggerPrice: 45_000 } }).ok).toBe(false);
    expect(canCancelOrderWs(nado, 'BTC/USDC:USDC', { trigger: true }).ok).toBe(false);

    const pacifica = new proMap.pacifica({ ...KEYS });
    pacifica.clients = { 'wss://ws.pacifica.fi/ws': makeFakeClient('wss://ws.pacifica.fi/ws', 1) };
    expect(isOrderSocketOpen(pacifica, 'BTC/USDC:USDC', 'futures')).toBe(true);
    expect(canCreateOrderWs(pacifica, { symbol: 'BTC/USDC:USDC', type: 'limit', side: 'buy', price: 50_000, params: { reduceOnly: true } }).ok).toBe(true);
    expect(canCreateOrderWs(pacifica, { symbol: 'BTC/USDC:USDC', type: 'limit', side: 'sell', price: 44_900, params: { triggerPrice: 45_000 } }).ok).toBe(false);
    expect(canCancelOrderWs(pacifica, 'BTC/USDC:USDC', { trigger: true }).ok).toBe(false);
  });
});
