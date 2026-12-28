import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerProviderFactory } from '@profitmaker/types';

/**
 * Margin orders through commands (#468): when ccxt would serve the order,
 * placing, listing, canceling, proposing and creating conditional orders all
 * refuse with NOT_SUPPORTED before touching ccxt or saving state, while a
 * specialized provider that implements margin still handles them.
 */

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getUserFromRequest: async () => ({ id: 'u1', email: 'u@x', name: null }),
  getSsoContextFromRequest: async () => ({ ssoUserId: 'sso-u1', bearer: 'sso' }),
}));

vi.mock('../services/authAccounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/authAccounts')>();
  return { ...actual, fetchCredentials: async () => ({ apiKey: 'k', secret: 's' }) };
});

const getCCXTInstance = vi.fn(async () => {
  throw new Error('getCCXTInstance must not be called for refused margin orders');
});
vi.mock('../services/ccxtCache', () => ({ getCCXTInstance }));

const dispatchUiCommand = vi.fn(async () => ({ id: 'ui-1', ok: true }));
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
const base = { account_id: 'acc-margin', exchange: 'binance', market: 'margin', symbol: 'BTC/USDT' } as const;

beforeAll(() => {
  if (!providerRegistry.has(ccxtProviderFactory.id)) {
    providerRegistry.register(ccxtProviderFactory);
  }
});

beforeEach(() => {
  getCCXTInstance.mockClear();
  dispatchUiCommand.mockClear();
  createConditional.mockClear();
});

describe('margin order commands on ccxt (#468)', () => {
  it('refuses orders.place, account.orders, orders.cancel, orders.cancelAll, conditional.create and orders.propose with NOT_SUPPORTED', async () => {
    const placeErr = await runCommand(
      'orders.place',
      { ...base, side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
      asSso(),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(placeErr).toMatchObject({
      body: { code: 'NOT_SUPPORTED', retryable: false, message: expect.stringContaining('was not sent') },
    });
    expect(placeErr).not.toHaveProperty('body.outcome');

    await expect(runCommand('account.orders', { ...base, status: 'open' }, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED' },
    });
    await expect(runCommand('account.orders', { ...base, status: 'all' }, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED' },
    });
    await expect(runCommand('orders.cancel', { ...base, order_id: '123' }, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });
    await expect(runCommand('orders.cancelAll', base, asSso())).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED' },
    });
    await expect(
      runCommand(
        'conditional.create',
        { ...base, side: 'sell', amount: 0.01, kind: 'stop_loss', when: 'below', trigger_price: 90_000, order_type: 'market' },
        asSso(),
      ),
    ).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });
    await expect(
      runCommand(
        'orders.propose',
        { ...base, side: 'buy', type: 'limit', amount: 0.01, price: 100_000, wait_s: 0 },
        asSso(),
      ),
    ).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('was not sent') },
    });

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
      const placed = await runCommand(
        'orders.place',
        { ...base, side: 'buy', type: 'limit', amount: 0.01, price: 100_000 },
        asSso(),
      );
      expect(placed.provider).toBe('custom-margin');
      expect(placed.value).toMatchObject({ id: 'm-1', market: 'margin', status: 'open' });

      const proposed = await runCommand(
        'orders.propose',
        { ...base, side: 'buy', type: 'limit', amount: 0.01, price: 100_000, wait_s: 0 },
        asSso(),
      );
      expect(proposed.value).toMatchObject({ status: 'pending' });
      expect(dispatchUiCommand).toHaveBeenCalledTimes(1);
    });
  });
});
