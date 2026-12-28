import ccxt from 'ccxt';
import { describe, expect, it } from 'vitest';
import { getCCXTInstance } from './ccxtCache';
import { isSandboxKey, requireEmulated, toSandbox } from './sandbox';

const addresses = (urls: unknown): string[] =>
  typeof urls === 'string' ? [urls] : Object.values(urls as object).flatMap(addresses);

describe('sandbox', () => {
  it('knows its keys from the keys of an exchange', () => {
    expect(isSandboxKey('mk_live_abc')).toBe(true);
    expect(isSandboxKey('vmPUZE6mv9SD5VNHk4HlWFsOr6aKE2zvsw0MuIgwCIPy')).toBe(false);
    expect(isSandboxKey(undefined)).toBe(false);
  });

  it.each(['binance', 'binanceusdm', 'bybit', 'okx'])('leaves no address of %s at the exchange', async (id) => {
    for (const exchange of [new (ccxt as any)[id](), new (ccxt as any).pro[id]()]) {
      await toSandbox(exchange);
      const all = addresses(exchange.urls.api);
      expect(all.length).toBeGreaterThan(0);
      for (const address of all) expect(address).toMatch(/^(https|wss):\/\/sandbox-api\.marketmaker\.cc(\/|$)/);
    }
  });

  it('keeps the error classes of Binance futures', async () => {
    const exchange = new ccxt.binanceusdm();
    await toSandbox(exchange);
    const url = 'https://sandbox-api.marketmaker.cc/fapi/v1/order';
    const answer = { code: -4164, msg: 'too small' };
    expect(() => exchange.handleErrors(400, 'Bad Request', url, 'POST', {}, JSON.stringify(answer), answer, {}, '')).toThrow(ccxt.InvalidOrder);
  });

  it('refuses an exchange it does not stand for', () => {
    expect(() => requireEmulated('kraken')).toThrow(/sandbox has no kraken/);
    expect(() => requireEmulated('okx')).not.toThrow();
  });

  it('builds no instance that would take its key to another exchange', async () => {
    await expect(getCCXTInstance({ exchangeId: 'kraken', apiKey: 'mk_live_abc', secret: 'mk_live_abc' })).rejects.toThrow(/sandbox has no kraken/);
  });
});
