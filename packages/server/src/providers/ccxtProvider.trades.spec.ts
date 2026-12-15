import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Trades variant forwarding (#85): the aggregated/raw choice reaches ccxt as the
 * endpoint of the symbol's market on Binance, and never reaches other
 * exchanges. ccxtCache is mocked, so nothing touches the network.
 */

const mocks = vi.hoisted(() => ({ current: null as any }));

vi.mock('../services/ccxtCache', () => ({
  getCCXTInstance: vi.fn(async () => mocks.current),
  releaseCCXTInstance: vi.fn(),
}));

const { ccxtProviderFactory, fetchTradesParams } = await import('./ccxtProvider');

const markets: Record<string, any> = {
  'BTC/USDT': { spot: true },
  'BTC/USDT:USDT': { swap: true, linear: true },
  'BTC/USD:BTC': { swap: true, inverse: true },
  'BTC/USDT:USDT-261225-100000-C': { option: true },
};

function fakeExchange(id = 'binance') {
  return {
    id,
    market: (symbol: string) => {
      if (!markets[symbol]) throw new Error('market not found');
      return markets[symbol];
    },
    loadMarkets: vi.fn(async () => markets),
    fetchTrades: vi.fn(async () => []),
  };
}

beforeEach(() => {
  mocks.current = fakeExchange();
});

describe('fetchTradesParams (#85)', () => {
  it('maps the spot names to the endpoint of each Binance market', () => {
    const ex = fakeExchange('binance');
    expect(fetchTradesParams(ex, 'BTC/USDT', { fetchTradesMethod: 'publicGetAggTrades' })).toEqual({ fetchTradesMethod: 'publicGetAggTrades' });
    expect(fetchTradesParams(ex, 'BTC/USDT', { fetchTradesMethod: 'publicGetTrades' })).toEqual({ fetchTradesMethod: 'publicGetTrades' });
    expect(fetchTradesParams(ex, 'BTC/USDT:USDT', { fetchTradesMethod: 'publicGetTrades' })).toEqual({ fetchTradesMethod: 'fapiPublicGetTrades' });
    expect(fetchTradesParams(ex, 'BTC/USD:BTC', { fetchTradesMethod: 'publicGetAggTrades' })).toEqual({ fetchTradesMethod: 'dapiPublicGetAggTrades' });
  });

  it('sends nothing for options, unknown symbols, other exchanges or no choice', () => {
    expect(fetchTradesParams(fakeExchange('binance'), 'BTC/USDT:USDT-261225-100000-C', { fetchTradesMethod: 'publicGetTrades' })).toEqual({});
    expect(fetchTradesParams(fakeExchange('binance'), 'NOPE/USDT', { fetchTradesMethod: 'publicGetTrades' })).toEqual({});
    expect(fetchTradesParams(fakeExchange('bybit'), 'BTC/USDT', { fetchTradesMethod: 'publicGetTrades' })).toEqual({});
    expect(fetchTradesParams(fakeExchange('binance'), 'BTC/USDT', {})).toEqual({});
    expect(fetchTradesParams(fakeExchange('binance'), 'BTC/USDT')).toEqual({});
  });
});

describe('ccxt instance fetchTrades (#85)', () => {
  it('passes since, limit and the mapped variant to ccxt', async () => {
    mocks.current = fakeExchange('binanceusdm');
    const instance = await ccxtProviderFactory.create({ exchangeId: 'binanceusdm' } as any);
    await instance.fetchTrades('BTC/USDT:USDT', 123, 50, { fetchTradesMethod: 'publicGetAggTrades' });
    expect(mocks.current.fetchTrades).toHaveBeenCalledWith('BTC/USDT:USDT', 123, 50, { fetchTradesMethod: 'fapiPublicGetAggTrades' });
  });

  it('keeps the plain call when no variant is asked', async () => {
    const instance = await ccxtProviderFactory.create({ exchangeId: 'binance' } as any);
    await instance.fetchTrades('BTC/USDT', undefined, 20);
    expect(mocks.current.fetchTrades).toHaveBeenCalledWith('BTC/USDT', undefined, 20);
    expect(mocks.current.loadMarkets).not.toHaveBeenCalled();
  });
});
