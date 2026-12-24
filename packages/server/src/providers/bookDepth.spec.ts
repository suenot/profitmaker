import { describe, expect, it, vi } from 'vitest';
import { bookDepth } from './bookDepth';

const ccxtInstance = { current: null as any };
vi.mock('../services/ccxtCache', () => ({ getCCXTInstance: async () => ccxtInstance.current }));

const { ccxtProviderFactory } = await import('./ccxtProvider');

describe('bookDepth', () => {
  it('takes the nearest depth that covers the request', () => {
    expect([1, 20, 21, 100].map((limit) => bookDepth('kucoin', 'BTC/USDT', limit))).toEqual([20, 20, 100, 100]);
    expect([7, 25, 50].map((limit) => bookDepth('htx', 'BTC/USDT', limit))).toEqual([10, 150, 150]);
    expect([1, 7, 200].map((limit) => bookDepth('bitfinex', 'BTC/USDT', limit))).toEqual([1, 25, 250]);
  });

  it('takes the deepest one when the request is deeper', () => {
    expect(bookDepth('kucoinfutures', 'BTC/USDT:USDT', 1000)).toBe(100);
    expect(bookDepth('lbank', 'BTC/USDT', 1000)).toBe(200);
    expect(bookDepth('deepcoin', 'BTC/USDT', 1000)).toBe(400);
  });

  it('holds Binance contracts to their list and leaves its spot market alone', () => {
    expect(bookDepth('binance', 'BTC/USDT:USDT', 25)).toBe(50);
    expect(bookDepth('binancecoinm', 'BTC/USD:BTC', 200)).toBe(500);
    expect(bookDepth('binance', 'BTC/USDT', 25)).toBe(25);
  });

  it('passes on what an exchange without a list was asked for, and no limit as none', () => {
    expect(bookDepth('okx', 'BTC/USDT', 7)).toBe(7);
    expect(bookDepth('kucoin', 'BTC/USDT', undefined)).toBeUndefined();
  });
});

describe('the ccxt provider', () => {
  it('asks the exchange for a depth it takes', async () => {
    const fetchOrderBook = vi.fn(async () => ({ bids: [], asks: [] }));
    ccxtInstance.current = { id: 'kucoin', fetchOrderBook };
    await (await ccxtProviderFactory.create({ exchange: 'kucoin' } as any)).fetchOrderBook('BTC/USDT', 5);
    expect(fetchOrderBook).toHaveBeenCalledWith('BTC/USDT', 20);
  });
});
