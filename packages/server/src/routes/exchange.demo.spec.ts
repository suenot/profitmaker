import { describe, expect, it, vi } from 'vitest';

/**
 * The REST routes on the demo provider (#201): invented market data and a paper
 * account answer through the same /api/exchange routes as ccxt, and venue
 * errors map to the same HTTP statuses.
 */

const ssoMock = vi.fn(async (): Promise<{ ssoUserId: string } | null> => null);
vi.mock('../middleware/requireUser', () => ({
  getSsoContextFromRequest: () => ssoMock(),
  getBearerToken: () => null,
  getUserFromRequest: async () => null,
}));

// A central account hands out different keys for reading and for trading.
const fetchCredsMock = vi.fn(async (args: { want?: string }) =>
  args.want === 'trade'
    ? { apiKey: 'acc-trade-key', secret: 'acc-trade-secret' }
    : { apiKey: 'acc-read-key', secret: 'acc-read-secret' },
);
vi.mock('../services/authAccounts', async (orig) => {
  const actual = await orig<typeof import('../services/authAccounts')>();
  return { ...actual, fetchCredentials: (args: { want?: string }) => fetchCredsMock(args) };
});

vi.mock('../services/egressIp', () => ({
  getCachedEgressIp: () => null,
}));

vi.mock('../providers', async () => {
  const { createDemoProviderFactory } = await import('../providers/demoProvider');
  const { frozenClock } = await import('@profitmaker/demo-exchange');
  const factory = createDemoProviderFactory({ clock: frozenClock(Date.parse('2026-06-01T12:00:00Z') * 1000) });
  return {
    providerRegistry: {
      resolve: async (config: Parameters<typeof factory.create>[0]) => ({ providerId: 'demo', instance: factory.create(config) }),
    },
  };
});

const { exchangeRoutes } = await import('./exchange');

const T0_MS = Date.parse('2026-06-01T12:00:00Z');
const PAPER = { exchangeId: 'binance', apiKey: 'demo', secret: 'demo' };

async function post(path: string, body: unknown) {
  const res = await exchangeRoutes.handle(
    new Request('http://localhost/api/exchange/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

describe('/api/exchange on the demo provider (#201)', () => {
  it('serves invented market data', async () => {
    const ticker = await post('fetchTicker', { config: { exchangeId: 'binance' }, symbol: 'BTC/USDT' });
    expect(ticker.status).toBe(200);
    expect(ticker.json).toMatchObject({ success: true, provider: 'demo', data: { symbol: 'BTC/USDT', timestamp: T0_MS } });

    const book = await post('fetchOrderBook', { config: { exchangeId: 'binance' }, symbol: 'ETH/USDT', limit: 5 });
    expect(book.status).toBe(200);
    expect(book.json.data.bids).toHaveLength(5);
  });

  it('answers 400 for a symbol the venue cannot list', async () => {
    const { status, json } = await post('fetchTicker', { config: { exchangeId: 'binance' }, symbol: 'BTC/USD:BTC' });
    expect(status).toBe(400);
    expect(json.error).toEqual(expect.any(String));
  });

  it('fills a paper order and keeps the account between requests', async () => {
    const btc = async () => (await post('fetchBalance', { config: PAPER })).json.data.BTC.total as number;
    const before = await btc();
    const { status, json } = await post('createOrder', { config: PAPER, symbol: 'BTC/USDT', type: 'market', side: 'buy', amount: 0.01 });
    expect(status).toBe(200);
    expect(json).toMatchObject({ success: true, provider: 'demo', data: { status: 'closed', filled: 0.01 } });
    expect(await btc()).toBeCloseTo(before + 0.01, 8);
  });

  it('refuses orders the paper account cannot take', async () => {
    const noPrice = await post('createOrder', { config: PAPER, symbol: 'BTC/USDT', type: 'limit', side: 'buy', amount: 0.01 });
    expect(noPrice.status).toBe(400);
    const noKeys = await post('createOrder', { config: { exchangeId: 'binance' }, symbol: 'BTC/USDT', type: 'market', side: 'buy', amount: 0.01 });
    expect(noKeys).toEqual({ status: 400, json: { error: 'API credentials required for this operation' } });
  });

  it('moves funds between paper wallets and refuses unknown ones', async () => {
    const ok = await post('transfer', { config: PAPER, code: 'usdt', amount: 10, fromAccount: 'spot', toAccount: 'funding' });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ success: true, provider: 'demo', data: { status: 'ok', code: 'USDT', amount: 10 } });
    const bad = await post('transfer', { config: PAPER, code: 'USDT', amount: 10, fromAccount: 'spot', toAccount: 'margin' });
    expect(bad.status).toBe(400);
  });

  it('keeps one paper account per central account, apart from its keys sent inline', async () => {
    ssoMock.mockResolvedValue({ ssoUserId: 'demo-user' });
    try {
      const btc = async (body: object) => (await post('fetchBalance', body)).json.data.BTC.total as number;
      const central = { accountId: 'acc-1', exchange: 'binance' };
      const before = await btc(central);
      const order = await post('createOrder', { ...central, symbol: 'BTC/USDT', type: 'market', side: 'buy', amount: 0.01 });
      expect(order.status).toBe(200);
      expect(await btc(central)).toBeCloseTo(before + 0.01, 8);
      expect(await btc({ config: { exchangeId: 'binance', apiKey: 'acc-trade-key', secret: 'acc-trade-secret' } })).toBe(before);
      expect(fetchCredsMock).toHaveBeenCalledWith(expect.objectContaining({ want: 'trade' }));
    } finally {
      ssoMock.mockResolvedValue(null);
    }
  });

  it('sets leverage to the market cap with "max"', async () => {
    const { status, json } = await post('setLeverages', {
      config: { ...PAPER, marketType: 'swap' },
      symbols: ['BTC/USDT:USDT'],
      leverage: 'max',
    });
    expect(status).toBe(200);
    expect(json.data).toEqual([expect.objectContaining({ symbol: 'BTC/USDT:USDT', leverage: 125, success: true })]);
  });
});
