import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * /api/exchange/fetchTrades forwards since, limit and the trades variant (#85)
 * and refuses variants outside the allowlist. The provider registry is mocked.
 */

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getSsoContextFromRequest: async () => null,
  getBearerToken: () => null,
  getUserFromRequest: async () => null,
}));

vi.mock('../services/egressIp', () => ({
  getCachedEgressIp: () => null,
}));

const fetchTradesMock = vi.fn(async () => [{ id: 't1' }]);
vi.mock('../providers', () => ({
  providerRegistry: {
    resolve: async () => ({ providerId: 'ccxt', instance: { fetchTrades: fetchTradesMock } }),
  },
}));

const { exchangeRoutes } = await import('./exchange');

async function post(body: unknown) {
  const res = await exchangeRoutes.handle(
    new Request('http://localhost/api/exchange/fetchTrades', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeEach(() => {
  fetchTradesMock.mockClear();
});

describe('POST /api/exchange/fetchTrades (#85)', () => {
  it('forwards since, limit and the variant to the provider', async () => {
    const { status, json } = await post({
      config: { exchangeId: 'binance' },
      symbol: 'BTC/USDT',
      since: 1_700_000_000_000,
      limit: 50,
      params: { fetchTradesMethod: 'publicGetTrades' },
    });
    expect(status).toBe(200);
    expect(json).toMatchObject({ success: true, data: [{ id: 't1' }] });
    expect(fetchTradesMock).toHaveBeenCalledWith('BTC/USDT', 1_700_000_000_000, 50, { fetchTradesMethod: 'publicGetTrades' });
  });

  it('still works without params', async () => {
    const { status } = await post({ config: { exchangeId: 'bybit' }, symbol: 'BTC/USDT', limit: 10 });
    expect(status).toBe(200);
    expect(fetchTradesMock).toHaveBeenCalledWith('BTC/USDT', undefined, 10, undefined);
  });

  it('refuses a method outside the allowlist', async () => {
    const { status } = await post({
      config: { exchangeId: 'binance' },
      symbol: 'BTC/USDT',
      params: { fetchTradesMethod: 'privateGetMyTrades' },
    });
    expect(status).toBeGreaterThanOrEqual(400);
    expect(fetchTradesMock).not.toHaveBeenCalled();
  });
});
