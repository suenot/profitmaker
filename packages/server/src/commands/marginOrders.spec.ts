import { readFileSync } from 'node:fs';
import ccxt from 'ccxt';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerProviderFactory } from '@profitmaker/types';

/**
 * Margin orders through commands (#468, #494, #496):
 * - Cross margin orders, listings, cancels, own trades and proposals work on
 *   Binance, Bitget, KuCoin, Bybit, OKX and Gate, forwarding `margin_mode` and
 *   `loan` through the adapter to ccxt's cross margin endpoints.
 * - `market.info` reports `margin_modes` and `margin_loans` per exchange.
 * - Other exchanges, isolated margin, missing `margin_mode`, trigger orders,
 *   attached TP/SL, `reduce_only: true`, and `conditional.create` on margin
 *   all refuse before touching ccxt or saving state.
 * - A specialized provider that implements margin still handles them.
 */

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getUserFromRequest: async () => ({ id: 'u1', email: 'u@x', name: null }),
  getSsoContextFromRequest: async () => ({ ssoUserId: 'sso-u1', bearer: 'sso' }),
}));

vi.mock('../services/authAccounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/authAccounts')>();
  return { ...actual, fetchCredentials: async () => ({ apiKey: 'k', secret: 'dGVzdA==', password: 'p' }) };
});

const MARKETS: Record<string, unknown[]> = JSON.parse(
  readFileSync(new URL('../testing/ccxtMarkets.json', import.meta.url), 'utf8'),
);
const CURRENCIES = Object.fromEntries(
  ['BTC', 'USDT'].map((code) => [code, { id: code, code, precision: 1e-8 }]),
);

interface Sent {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

const currentExchange = { ex: null as unknown, sent: [] as Sent[] };
const getCCXTInstance = vi.fn(async () => {
  if (!currentExchange.ex) throw new Error('getCCXTInstance must not be called for refused margin orders');
  return currentExchange.ex;
});
vi.mock('../services/ccxtCache', () => ({ getCCXTInstance }));

const dispatchUiCommand = vi.fn(async (_cmd?: unknown) => ({ id: 'ui-1', ok: true }));
vi.mock('../services/uiCommands', () => ({
  dispatchUiCommand,
  broadcastUiCommand: vi.fn(),
}));

const createConditional = vi.fn();
vi.mock('../db', () => ({
  repos: {
    conditional: {
      countActive: async () => 0,
      create: createConditional,
      list: async () => [],
      cancel: async () => null,
    },
  },
}));

const { runCommand } = await import('./routes');
const { providerRegistry } = await import('../providers/registry');
const { ccxtProviderFactory } = await import('../providers/ccxtProvider');

const asSso = () => new Request('http://x/api/v2/commands/x', { headers: { authorization: 'Bearer sso' } });
const scopeFor = (exchange: string) => ({ account_id: 'acc-margin', exchange, market: 'margin' as const, symbol: 'BTC/USDT' });

function offlineExchange(
  id: 'binance' | 'bitget' | 'kucoin' | 'bybit' | 'okx' | 'gate' | 'htx',
  defaultType = 'margin',
  overrides: {
    bybit?: { unifiedMarginStatus?: number; marginMode?: string; spotMarginMode?: string };
    okx?: { acctLv?: string; autoLoan?: boolean; enableSpotBorrow?: boolean; availBal?: string };
    gate?: { mode?: string };
  } = {},
) {
  const ExchangeCtor = (ccxt as unknown as Record<string, new (cfg: Record<string, unknown>) => any>)[id];
  const ex = new ExchangeCtor({
    apiKey: 'test',
    secret: 'dGVzdA==',
    password: 'test',
    enableRateLimit: false,
    options: {
      defaultType,
      uta: false,
      unifiedAccount: false,
      enableUnifiedMargin: false,
      enableUnifiedAccount: true,
      unifiedMarginStatus: 6,
    },
  });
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

    if (id === 'binance') {
      if (url.pathname === '/sapi/v1/margin/isolated/account') {
        return new Response(
          JSON.stringify({
            assets: [
              {
                symbol: 'BTCUSDT',
                baseAsset: { asset: 'BTC', free: '0.25', locked: '0.05', totalAsset: '0.3', borrowed: '0.1', interest: '0.001' },
                quoteAsset: { asset: 'USDT', free: '500', locked: '100', totalAsset: '600', borrowed: '0', interest: '0' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname === '/sapi/v1/asset/transfer') {
        return new Response(JSON.stringify({ tranId: 777 }), { status: 200 });
      }
      if (init.method === 'POST') {
        return new Response(
          JSON.stringify({
            orderId: 901,
            symbol: 'BTCUSDT',
            side: body.side ?? 'BUY',
            type: body.type ?? 'LIMIT',
            origQty: '0.01',
            executedQty: '0',
            price: '100000',
            status: 'NEW',
            transactTime: 1_700_000_000_000,
          }),
          { status: 200 },
        );
      }
      if (url.pathname === '/sapi/v1/margin/openOrders') {
        return new Response(
          JSON.stringify([
            {
              orderId: 901,
              symbol: 'BTCUSDT',
              side: 'BUY',
              type: 'LIMIT',
              origQty: '0.01',
              executedQty: '0',
              price: '100000',
              status: 'NEW',
              time: 1_700_000_000_000,
            },
          ]),
          { status: 200 },
        );
      }
      if (init.method === 'DELETE') {
        return new Response(
          JSON.stringify({
            orderId: Number(body.orderId ?? 901),
            symbol: 'BTCUSDT',
            side: 'BUY',
            type: 'LIMIT',
            origQty: '0.01',
            executedQty: '0',
            price: '100000',
            status: 'CANCELED',
            transactTime: 1_700_000_000_000,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (id === 'bitget') {
      return new Response(JSON.stringify({ code: '00000', data: { orderId: '902', orderList: [], fills: [] } }), { status: 200 });
    }
    if (id === 'kucoin') {
      return new Response(JSON.stringify({ code: '200000', data: { orderId: '903', items: [] } }), { status: 200 });
    }
    if (id === 'bybit') {
      if (url.pathname === '/v5/account/info') {
        return new Response(
          JSON.stringify({
            retCode: 0,
            retMsg: 'OK',
            result: {
              unifiedMarginStatus: overrides.bybit?.unifiedMarginStatus ?? 6,
              marginMode: overrides.bybit?.marginMode ?? 'REGULAR_MARGIN',
            },
          }),
          { status: 200 },
        );
      }
      if (url.pathname === '/v5/spot-margin-trade/state') {
        return new Response(
          JSON.stringify({
            retCode: 0,
            retMsg: 'OK',
            result: { spotMarginMode: overrides.bybit?.spotMarginMode ?? '1' },
          }),
          { status: 200 },
        );
      }
      if (init.method === 'POST' && url.pathname === '/v5/order/create') {
        return new Response(
          JSON.stringify({ retCode: 0, retMsg: 'OK', result: { orderId: '904' } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ retCode: 0, result: { list: [] } }), { status: 200 });
    }
    if (id === 'okx') {
      if (url.pathname === '/api/v5/account/config') {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              {
                acctLv: overrides.okx?.acctLv ?? '3',
                autoLoan: overrides.okx?.autoLoan ?? true,
                enableSpotBorrow: overrides.okx?.enableSpotBorrow ?? false,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname === '/api/v5/account/balance') {
        const bal = overrides.okx?.availBal ?? '5000';
        return new Response(
          JSON.stringify({
            code: '0',
            data: [{ details: [{ ccy: String(body.ccy ?? 'USDT'), availBal: bal, cashBal: bal, frozenBal: '0' }] }],
          }),
          { status: 200 },
        );
      }
      if (init.method === 'POST' && url.pathname === '/api/v5/trade/batch-orders') {
        return new Response(JSON.stringify({ code: '0', data: [{ ordId: '905', sCode: '0' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
    }
    if (id === 'gate') {
      if (url.pathname === '/api/v4/unified/unified_mode') {
        return new Response(JSON.stringify({ mode: overrides.gate?.mode ?? 'multi_currency' }), { status: 200 });
      }
      if (init.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: '906',
            currency_pair: 'BTC_USDT',
            side: body.side ?? 'buy',
            type: body.type ?? 'limit',
            amount: '0.01',
            price: '100000',
            status: 'open',
            create_time_ms: 1_700_000_000_000,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response(JSON.stringify({ status: 'ok', data: { orders: [] } }), { status: 200 });
  };
  currentExchange.ex = ex;
  currentExchange.sent = sent;
  return { ex, sent };
}

beforeAll(() => {
  if (!providerRegistry.has(ccxtProviderFactory.id)) {
    providerRegistry.register(ccxtProviderFactory);
  }
});

beforeEach(() => {
  currentExchange.ex = null;
  currentExchange.sent = [];
  getCCXTInstance.mockClear();
  dispatchUiCommand.mockClear();
  createConditional.mockClear();
});

describe('cross margin order commands on ccxt (#494)', () => {
  it('places, lists, cancels, cancelAlls, reads trades and proposes cross margin orders on Binance', async () => {
    const { sent } = offlineExchange('binance', 'margin');
    const base = scopeFor('binance');

    const placed = await runCommand(
      'orders.place',
      { ...base, margin_mode: 'cross', loan: 'borrow', side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
      asSso(),
    );
    expect(placed.value).toMatchObject({ id: '901', market: 'margin', status: 'open' });

    const open = await runCommand('account.orders', { ...base, margin_mode: 'cross', status: 'open' }, asSso());
    expect((open.value as { orders: unknown[] }).orders).toHaveLength(1);

    await runCommand('account.orders', { ...base, margin_mode: 'cross', status: 'all' }, asSso());
    await runCommand('account.myTrades', { ...base, margin_mode: 'cross' }, asSso());
    await runCommand('orders.cancel', { ...base, margin_mode: 'cross', order_id: '901' }, asSso());
    const canceledAll = await runCommand('orders.cancelAll', { ...base, margin_mode: 'cross' }, asSso());
    expect(canceledAll.value).toMatchObject({ canceled: ['901'], failed: [] });

    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /sapi/v1/margin/order',
      'GET /sapi/v1/margin/openOrders',
      'GET /sapi/v1/margin/allOrders',
      'GET /sapi/v1/margin/myTrades',
      'DELETE /sapi/v1/margin/order',
      'GET /sapi/v1/margin/openOrders',
      'DELETE /sapi/v1/margin/order',
    ]);
    expect(sent[0]!.body).toMatchObject({ sideEffectType: 'MARGIN_BUY' });

    const proposed = await runCommand(
      'orders.propose',
      { ...base, margin_mode: 'cross', loan: 'repay', side: 'sell', type: 'limit', amount: 0.01, price: 100_000, wait_s: 0 },
      asSso(),
    );
    expect(proposed.value).toMatchObject({ status: 'pending' });
    expect(dispatchUiCommand).toHaveBeenCalledTimes(1);
    expect(dispatchUiCommand.mock.calls[0]?.[0]).toMatchObject({
      type: 'propose_order',
      payload: { order: { market: 'margin', margin_mode: 'cross', loan: 'repay' } },
    });

    const proposalId = (proposed.value as { proposal_id: string }).proposal_id;
    const confirmed = await runCommand('orders.confirmProposal', { proposal_id: proposalId }, asSso());
    expect(confirmed.value).toMatchObject({ status: 'placed', order: { id: '901', market: 'margin' } });
    expect(sent[sent.length - 1]).toMatchObject({
      method: 'POST',
      path: '/sapi/v1/margin/order',
      body: { side: 'SELL', sideEffectType: 'AUTO_REPAY' },
    });
  });

  it('reports margin_modes and margin_loans in market.info per exchange and market', async () => {
    for (const id of ['binance', 'bitget', 'kucoin'] as const) {
      offlineExchange(id, 'margin');
      const info = await runCommand('market.info', { exchange: id, market: 'margin', symbol: 'BTC/USDT' }, asSso());
      expect(info.value).toMatchObject({
        margin_modes: ['cross', 'isolated'],
        margin_loans: ['none', 'borrow', 'repay'],
        trigger_orders: false,
        attached_tp_sl: false,
      });
    }

    offlineExchange('gate', 'margin');
    const gateInfo = await runCommand('market.info', { exchange: 'gate', market: 'margin', symbol: 'BTC/USDT' }, asSso());
    expect(gateInfo.value).toMatchObject({
      margin_modes: ['cross'],
      margin_loans: ['none', 'borrow', 'repay'],
      trigger_orders: false,
      attached_tp_sl: false,
    });

    for (const id of ['bybit', 'okx'] as const) {
      offlineExchange(id, 'margin');
      const info = await runCommand('market.info', { exchange: id, market: 'margin', symbol: 'BTC/USDT' }, asSso());
      expect(info.value).toMatchObject({
        margin_modes: ['cross'],
        margin_loans: ['none', 'borrow'],
        trigger_orders: false,
        attached_tp_sl: false,
      });
    }

    // Pairs that disable isolated margin omit 'isolated' from margin_modes.
    const { ex: binanceEx } = offlineExchange('binance', 'margin');
    (binanceEx.markets['BTC/USDT'] as Record<string, unknown>).isolated = false;
    const noIso = await runCommand('market.info', { exchange: 'binance', market: 'margin', symbol: 'BTC/USDT' }, asSso());
    expect(noIso.value).toMatchObject({ margin_modes: ['cross'], margin_loans: ['none', 'borrow', 'repay'] });

    offlineExchange('htx', 'margin');
    const htxMargin = await runCommand('market.info', { exchange: 'htx', market: 'margin', symbol: 'BTC/USDT' }, asSso());
    expect(htxMargin.value).toMatchObject({ margin_modes: [], margin_loans: [] });

    offlineExchange('binance', 'spot');
    const binanceSpot = await runCommand('market.info', { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }, asSso());
    expect(binanceSpot.value).toMatchObject({ margin_modes: [], margin_loans: [] });
  });

  it('places and enforces account checks through commands on Bybit, OKX and Gate (#496)', async () => {
    const bybitOk = offlineExchange('bybit', 'margin', { bybit: { unifiedMarginStatus: 6, marginMode: 'REGULAR_MARGIN', spotMarginMode: '1' } });
    const placedBybit = await runCommand(
      'orders.place',
      { ...scopeFor('bybit'), margin_mode: 'cross', loan: 'borrow', side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
      asSso(),
    );
    expect(placedBybit.value).toMatchObject({ id: '904', market: 'margin' });
    expect(bybitOk.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /v5/account/info',
      'GET /v5/spot-margin-trade/state',
      'POST /v5/order/create',
    ]);

    offlineExchange('bybit', 'margin', { bybit: { unifiedMarginStatus: 6, marginMode: 'ISOLATED_MARGIN', spotMarginMode: '1' } });
    const bybitRefused = await runCommand(
      'orders.place',
      { ...scopeFor('bybit'), margin_mode: 'cross', loan: 'borrow', side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
      asSso(),
    ).then(() => null, (e: unknown) => e);
    expect(bybitRefused).toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringMatching(/Margin Mode.*was not sent/i) },
    });
    expect(bybitRefused).not.toHaveProperty('body.outcome');

    const okxLow = offlineExchange('okx', 'margin', { okx: { acctLv: '3', autoLoan: true, availBal: '500' } });
    const okxRefused = await runCommand(
      'orders.place',
      { ...scopeFor('okx'), margin_mode: 'cross', loan: 'none', side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
      asSso(),
    ).then(() => null, (e: unknown) => e);
    expect(okxRefused).toMatchObject({
      body: { code: 'INSUFFICIENT_FUNDS', message: expect.stringMatching(/1000 USDT.*500 USDT.*was not sent/i) },
    });
    expect(okxRefused).not.toHaveProperty('body.outcome');
    expect(okxLow.sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/v5/account/config',
      'GET /api/v5/account/balance',
    ]);

    const gateOk = offlineExchange('gate', 'margin', { gate: { mode: 'multi_currency' } });
    const placedGate = await runCommand(
      'orders.place',
      { ...scopeFor('gate'), margin_mode: 'cross', loan: 'repay', side: 'sell', type: 'limit', amount: 0.01, price: 100_000 },
      asSso(),
    );
    expect(placedGate.value).toMatchObject({ id: '906', market: 'margin' });
    expect(gateOk.sent[1]!.body).toMatchObject({ account: 'unified', auto_borrow: false, auto_repay: true });

    // Bybit and OKX refuse loan: repay up front on orders.propose without touching ccxt.
    getCCXTInstance.mockClear();
    dispatchUiCommand.mockClear();
    for (const id of ['bybit', 'okx'] as const) {
      await expect(
        runCommand(
          'orders.propose',
          { ...scopeFor(id), margin_mode: 'cross', loan: 'repay', side: 'sell', type: 'limit', amount: 0.01, price: 100_000, wait_s: 0 },
          asSso(),
        ),
      ).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') } });
    }
    expect(getCCXTInstance).not.toHaveBeenCalled();
    expect(dispatchUiCommand).not.toHaveBeenCalled();
  });

  it('reads isolated margin balances per pair, transfers into and out of one pair, and runs isolated orders on Binance (#497)', async () => {
    const { sent } = offlineExchange('binance', 'margin');
    const base = scopeFor('binance');

    const isoAll = await runCommand('account.balances', { account_id: 'acc-margin', exchange: 'binance', market: 'margin', wallet: 'isolated' }, asSso());
    expect(isoAll.value).toMatchObject({
      wallet: 'isolated',
      balances: [],
      pairs: [
        {
          symbol: 'BTC/USDT',
          balances: [
            { currency: 'BTC', free: 0.25, used: 0.05, total: 0.3, borrowed: 0.1, interest: 0.001 },
            { currency: 'USDT', free: 500, used: 100, total: 600, borrowed: 0, interest: 0 },
          ],
        },
      ],
    });

    const isoOne = await runCommand(
      'account.balances',
      { account_id: 'acc-margin', exchange: 'binance', market: 'margin', wallet: 'isolated', symbol: 'BTC/USDT' },
      asSso(),
    );
    expect(isoOne.value).toMatchObject({
      wallet: 'isolated',
      symbol: 'BTC/USDT',
      balances: [
        { currency: 'BTC', free: 0.25, used: 0.05, total: 0.3, borrowed: 0.1, interest: 0.001 },
        { currency: 'USDT', free: 500, used: 100, total: 600, borrowed: 0, interest: 0 },
      ],
    });

    const wallets = await runCommand('account.transferWallets', { account_id: 'acc-margin', exchange: 'binance' }, asSso());
    expect((wallets.value as { wallets: Array<{ id: string; needs_symbol?: boolean }> }).wallets).toContainEqual({
      id: 'isolated',
      label: 'Isolated margin',
      needs_symbol: true,
    });

    const tfBal = await runCommand(
      'account.transferBalances',
      { account_id: 'acc-margin', exchange: 'binance', wallet: 'isolated', symbol: 'BTC/USDT' },
      asSso(),
    );
    expect(tfBal.value).toMatchObject({
      wallet: 'isolated',
      symbol: 'BTC/USDT',
      balances: [
        { currency: 'BTC', free: 0.25 },
        { currency: 'USDT', free: 500 },
      ],
    });

    const tf = await runCommand(
      'account.transfer',
      { account_id: 'acc-margin', exchange: 'binance', currency: 'USDT', amount: 100, from: 'spot', to: 'isolated', symbol: 'BTC/USDT' },
      asSso(),
    );
    expect(tf.value).toMatchObject({
      transfer: { id: '777', currency: 'USDT', amount: 100, from: 'spot', to: 'isolated', symbol: 'BTC/USDT' },
    });

    const placed = await runCommand(
      'orders.place',
      { ...base, margin_mode: 'isolated', loan: 'borrow', side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
      asSso(),
    );
    expect(placed.value).toMatchObject({ id: '901', market: 'margin', status: 'open' });
    await runCommand('account.orders', { ...base, margin_mode: 'isolated', status: 'open' }, asSso());
    await runCommand('account.orders', { ...base, margin_mode: 'isolated', status: 'all' }, asSso());
    await runCommand('account.myTrades', { ...base, margin_mode: 'isolated' }, asSso());
    await runCommand('orders.cancel', { ...base, margin_mode: 'isolated', order_id: '901' }, asSso());
    await runCommand('orders.cancelAll', { ...base, margin_mode: 'isolated' }, asSso());

    const orderCalls = sent.filter((r) => r.path.startsWith('/sapi/v1/margin/') && !r.path.includes('isolated/account'));
    expect(orderCalls.length).toBeGreaterThanOrEqual(6);
    for (const r of orderCalls) expect(r.body.isIsolated).toBe('true');
  });
});

describe('refused margin order commands on ccxt (#468, #494)', () => {
  it('refuses market: margin without margin_mode with BAD_REQUEST on every margin command', async () => {
    const base = scopeFor('binance');
    await expect(runCommand('orders.place', { ...base, side: 'buy', type: 'limit', amount: 0.01, price: 100_000 }, asSso())).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST' },
    });
    await expect(runCommand('orders.propose', { ...base, side: 'buy', type: 'limit', amount: 0.01, price: 100_000, wait_s: 0 }, asSso())).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST' },
    });
    await expect(runCommand('orders.cancel', { ...base, order_id: '123' }, asSso())).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST' },
    });
    await expect(runCommand('orders.cancelAll', base, asSso())).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST' },
    });
    await expect(runCommand('account.orders', { ...base, status: 'open' }, asSso())).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST' },
    });
    await expect(runCommand('account.myTrades', base, asSso())).rejects.toMatchObject({
      body: { code: 'BAD_REQUEST' },
    });

    expect(getCCXTInstance).not.toHaveBeenCalled();
    expect(dispatchUiCommand).not.toHaveBeenCalled();
  });

  it('refuses unsupported exchanges with NOT_SUPPORTED before touching ccxt or saving state', async () => {
    const base = scopeFor('htx');
    const placeErr = await runCommand(
      'orders.place',
      { ...base, margin_mode: 'cross', side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
      asSso(),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(placeErr).toMatchObject({
      body: { code: 'NOT_SUPPORTED', retryable: false, message: expect.stringContaining('was not sent') },
    });
    expect(placeErr).not.toHaveProperty('body.outcome');

    await expect(runCommand('account.orders', { ...base, margin_mode: 'cross', status: 'open' }, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED' },
    });
    await expect(runCommand('account.orders', { ...base, margin_mode: 'cross', status: 'all' }, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED' },
    });
    await expect(runCommand('account.myTrades', { ...base, margin_mode: 'cross' }, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED' },
    });
    await expect(runCommand('orders.cancel', { ...base, margin_mode: 'cross', order_id: '123' }, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });
    await expect(runCommand('orders.cancelAll', { ...base, margin_mode: 'cross' }, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED' },
    });
    await expect(
      runCommand(
        'orders.propose',
        { ...base, margin_mode: 'cross', side: 'buy', type: 'limit', amount: 0.01, price: 100_000, wait_s: 0 },
        asSso(),
      ),
    ).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });

    expect(getCCXTInstance).not.toHaveBeenCalled();
    expect(createConditional).not.toHaveBeenCalled();
    expect(dispatchUiCommand).not.toHaveBeenCalled();
  });

  it('refuses reduce_only, trigger orders, attached TP/SL and conditional.create on Binance cross and isolated margin', async () => {
    const base = scopeFor('binance');

    const forbiddenOrders = [];
    for (const margin_mode of ['cross', 'isolated'] as const) {
      forbiddenOrders.push(
        { ...base, margin_mode, side: 'sell' as const, type: 'limit' as const, amount: 0.01, price: 100_000, reduce_only: true },
        { ...base, margin_mode, side: 'sell' as const, type: 'limit' as const, amount: 0.01, price: 100_000, trigger_price: 95_000, trigger_when: 'below' as const },
        { ...base, margin_mode, side: 'buy' as const, type: 'limit' as const, amount: 0.01, price: 100_000, take_profit: { trigger_price: 110_000 } },
        { ...base, margin_mode, side: 'buy' as const, type: 'limit' as const, amount: 0.01, price: 100_000, stop_loss: { trigger_price: 90_000 } },
      );
    }
    for (const order of forbiddenOrders) {
      await expect(runCommand('orders.place', order, asSso())).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
      await expect(runCommand('orders.propose', { ...order, wait_s: 0 }, asSso())).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
    }

    for (const id of ['binance', 'bitget', 'kucoin', 'bybit', 'okx', 'gate'] as const) {
      await expect(
        runCommand(
          'conditional.create',
          { ...scopeFor(id), side: 'sell', amount: 0.01, kind: 'stop_loss', when: 'below', trigger_price: 90_000, order_type: 'market' },
          asSso(),
        ),
      ).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
      });
    }

    expect(getCCXTInstance).not.toHaveBeenCalled();
    expect(createConditional).not.toHaveBeenCalled();
    expect(dispatchUiCommand).not.toHaveBeenCalled();
  });

  describe('a dedicated provider that implements margin still handles margin orders', () => {
    const createOrder = vi.fn(async (symbol: string, type: string, side: string, amount: number, price?: number) => ({
      id: 'm-1',
      symbol,
      type,
      side,
      amount,
      price,
      filled: 0,
      status: 'open',
      timestamp: 1_700_000_000_000,
    }));
    const custom: ServerProviderFactory = {
      id: 'custom-margin',
      displayName: 'Custom Margin',
      supportedExchanges: ['binance'],
      priority: 10,
      capabilities: { markets: ['margin'], trading: true },
      create: () => ({
        fetchTicker: async () => ({}),
        fetchOrderBook: async () => ({}),
        fetchTrades: async () => [],
        fetchOHLCV: async () => [],
        fetchBalance: async () => ({}),
        getCapabilities: async () => ({ has: {}, markets: [], symbols: [], timeframes: [], fees: {} }),
        getMarket: async () => null,
        watch: async () => ({}),
        dispose: async () => undefined,
        supportsWatch: () => false,
        trading: {
          createOrder,
          cancelOrder: async (id, symbol) => ({ id, symbol, type: 'limit', side: 'buy', amount: 0.01, price: 100_000, filled: 0, status: 'canceled', timestamp: 1_700_000_000_000 }),
          fetchMyTrades: async () => [],
          fetchOrders: async () => [],
          fetchOpenOrders: async () => [],
          fetchPositions: async () => [],
          fetchLedger: async () => [],
          leverageMarkets: async () => [],
          fetchLeverages: async () => [],
          setLeverage: async (leverage, symbol) => ({ symbol, leverage, success: true, message: 'ok' }),
        },
      }),
    };

    beforeAll(() => {
      providerRegistry.register(custom);
    });
    afterAll(() => {
      providerRegistry.unregister(custom.id);
    });

    it('routes margin orders and proposals to the dedicated provider instead of refusing them', async () => {
      const base = scopeFor('binance');
      const placed = await runCommand(
        'orders.place',
        { ...base, margin_mode: 'cross', loan: 'borrow', side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
        asSso(),
      );
      expect(placed.provider).toBe('custom-margin');
      expect(placed.value).toMatchObject({ id: 'm-1', market: 'margin', status: 'open' });
      expect(createOrder).toHaveBeenCalledWith(
        'BTC/USDT',
        'limit',
        'buy',
        0.01,
        100_000,
        expect.objectContaining({ marginMode: 'cross', marginLoan: 'borrow' }),
      );

      const proposed = await runCommand(
        'orders.propose',
        { ...base, margin_mode: 'cross', side: 'buy', type: 'limit', amount: 0.01, price: 100_000, wait_s: 0 },
        asSso(),
      );
      expect(proposed.value).toMatchObject({ status: 'pending' });
      expect(dispatchUiCommand).toHaveBeenCalledTimes(1);
    });
  });
});
