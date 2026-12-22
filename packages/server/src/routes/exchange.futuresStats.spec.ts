import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * /futuresStats (#50): public route, the provider is faked. Asserted: the
 * snapshot passes through, a provider without the method answers 501, and a
 * pair with no derivatives market answers 404 with a readable error.
 */

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getSsoContextFromRequest: async () => null,
  getBearerToken: () => null,
  getUserFromRequest: async () => null,
}));

let instance: Record<string, unknown> = {};
vi.mock('../providers', () => ({
  providerRegistry: {
    resolve: async () => ({ providerId: 'ccxt', instance }),
  },
}));

const { exchangeRoutes } = await import('./exchange');

async function post(body: unknown) {
  const res = await exchangeRoutes.handle(
    new Request('http://localhost/api/exchange/futuresStats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, json: await res.json().catch(() => null) };
}

const body = { config: { exchangeId: 'binance', marketType: 'futures' }, symbol: 'BTC/USDT' };

beforeEach(() => {
  instance = {};
});

describe('/futuresStats', () => {
  it('returns the snapshot', async () => {
    const fetchFuturesStats = vi.fn(async () => ({ symbol: 'BTC/USDT:USDT', fundingRate: 0.0001, asOfUs: 1, unsupported: [], failed: [] }));
    instance = { fetchFuturesStats };
    const { status, json } = await post(body);
    expect(status).toBe(200);
    expect(json).toMatchObject({ success: true, provider: 'ccxt', data: { symbol: 'BTC/USDT:USDT', fundingRate: 0.0001 } });
    expect(fetchFuturesStats).toHaveBeenCalledWith('BTC/USDT');
  });

  it('answers 501 when the provider has no futures statistics', async () => {
    const { status, json } = await post(body);
    expect(status).toBe(501);
    expect(json.error).toMatch(/does not serve futures statistics/);
  });

  it('answers 404 when the pair has no derivatives market', async () => {
    instance = { fetchFuturesStats: async () => null };
    const { status, json } = await post(body);
    expect(status).toBe(404);
    expect(json.error).toBe('binance has no perpetual or futures market for BTC/USDT');
  });

  it('rejects a body without a symbol', async () => {
    instance = { fetchFuturesStats: async () => null };
    const { status } = await post({ config: body.config });
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
  });
});
