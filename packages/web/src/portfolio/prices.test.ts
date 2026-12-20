import { describe, expect, it, vi } from 'vitest';
import { flush } from 'solid-js';
import { USD_PRICE_TTL_MS, createUsdPrices } from './prices';
import { tick } from '../widgets/testing';

function setup(o: { symbols?: string[]; bids?: Record<string, number | Error>; listFails?: number } = {}) {
  let t = 1_000_000;
  let listFails = o.listFails ?? 0;
  const spotSymbols = vi.fn(async () => {
    if (listFails > 0) {
      listFails -= 1;
      throw new Error('down');
    }
    return o.symbols ?? ['BTC/USDT', 'ETH/USDC', 'SOL/USDT', 'SOL/USDC'];
  });
  const bids = { 'BTC/USDT': 100, 'ETH/USDC': 10, 'SOL/USDT': 2, ...o.bids };
  const bid = vi.fn(async (_e: string, s: string) => {
    const b = (bids as Record<string, number | Error>)[s];
    if (b instanceof Error) throw b;
    return b ?? null;
  });
  const p = createUsdPrices({ spotSymbols, bid }, { now: () => t });
  return { p, spotSymbols, bid, bids: bids as Record<string, number | Error>, advance: (ms: number) => void (t += ms) };
}

async function settle() {
  await tick();
  await tick();
  flush();
}

describe('USD prices', () => {
  it('counts USD stablecoins 1:1 without a request', () => {
    const { p, spotSymbols } = setup();
    p.want([{ exchange: 'binance', currency: 'USDT' }]);
    expect(p.valueOf('binance', 'usdc', 5)).toEqual({ value: 5, loading: false });
    expect(spotSymbols).not.toHaveBeenCalled();
  });

  it('prices a coin at the bid of the first listed USD quote, once per exchange and coin', async () => {
    const { p, spotSymbols, bid } = setup();
    p.want([{ exchange: 'binance', currency: 'BTC' }, { exchange: 'binance', currency: 'ETH' }, { exchange: 'Binance', currency: 'btc' }]);
    flush();
    expect(p.valueOf('binance', 'BTC', 2)).toEqual({ loading: true });
    await settle();
    expect(p.valueOf('binance', 'BTC', 2)).toEqual({ value: 200, loading: false });
    expect(p.valueOf('binance', 'ETH', 2)).toEqual({ value: 20, loading: false });
    expect(spotSymbols).toHaveBeenCalledTimes(1);
    expect(bid.mock.calls.map((c) => c[1])).toEqual(['BTC/USDT', 'ETH/USDC']);
  });

  it('leaves a coin without a USD market unpriced, not loading', async () => {
    const { p } = setup();
    p.want([{ exchange: 'binance', currency: 'XYZ' }]);
    await settle();
    expect(p.valueOf('binance', 'XYZ', 3)).toEqual({ loading: false });
  });

  it('tries the next quote when a bid fails, and takes the price again after the TTL', async () => {
    const { p, bid, bids, advance } = setup({ bids: { 'SOL/USDT': new Error('gone') } });
    p.want([{ exchange: 'binance', currency: 'SOL' }]);
    await settle();
    expect(p.price('binance', 'SOL')).toMatchObject({ price: undefined, loading: false });
    bids['SOL/USDC'] = 3;
    p.want([{ exchange: 'binance', currency: 'SOL' }]);
    await settle();
    expect(bid).toHaveBeenCalledTimes(2);
    advance(USD_PRICE_TTL_MS);
    p.want([{ exchange: 'binance', currency: 'SOL' }]);
    await settle();
    expect(p.valueOf('binance', 'SOL', 1)).toEqual({ value: 3, loading: false });
  });

  it('keeps the previous price and marks it stale when an update fails', async () => {
    const { p, bids, advance } = setup();
    p.want([{ exchange: 'binance', currency: 'BTC' }]);
    await settle();
    bids['BTC/USDT'] = new Error('timeout');
    advance(USD_PRICE_TTL_MS);
    p.want([{ exchange: 'binance', currency: 'BTC' }]);
    await settle();
    expect(p.valueOf('binance', 'BTC', 1)).toEqual({ value: 100, stale: true, loading: false });
  });

  it('prices a non-USD stablecoin through its market, not 1:1', async () => {
    const { p } = setup({ symbols: ['JPYC/USDT'], bids: { 'JPYC/USDT': 0.007 } });
    p.want([{ exchange: 'binance', currency: 'JPYC' }]);
    await settle();
    expect(p.valueOf('binance', 'JPYC', 1000).value).toBeCloseTo(7);
  });

  it('keeps the previous price when the market has no bid now, and marks a first failure', async () => {
    const { p, bids, advance } = setup();
    p.want([{ exchange: 'binance', currency: 'BTC' }, { exchange: 'binance', currency: 'ETH' }]);
    bids['ETH/USDC'] = new Error('down');
    await settle();
    expect(p.valueOf('binance', 'ETH', 1)).toEqual({ failed: true, loading: false });
    bids['BTC/USDT'] = null as never;
    advance(USD_PRICE_TTL_MS);
    p.want([{ exchange: 'binance', currency: 'BTC' }]);
    await settle();
    expect(p.valueOf('binance', 'BTC', 1)).toEqual({ value: 100, stale: true, loading: false });
  });

  it('does not keep a failed symbol list', async () => {
    const { p, spotSymbols, advance } = setup({ listFails: 1 });
    p.want([{ exchange: 'binance', currency: 'BTC' }]);
    await settle();
    advance(USD_PRICE_TTL_MS);
    p.want([{ exchange: 'binance', currency: 'BTC' }]);
    await settle();
    expect(spotSymbols).toHaveBeenCalledTimes(2);
    expect(p.valueOf('binance', 'BTC', 1)).toEqual({ value: 100, loading: false });
  });
});
