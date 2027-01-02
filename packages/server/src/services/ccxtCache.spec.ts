import ccxt from 'ccxt';
import { describe, it, expect, vi } from 'vitest';
import {
  canonicalExchangeId,
  createCacheKey,
  getCCXTInstance,
  peekCCXTInstance,
  type CCXTInstanceConfig,
} from './ccxtCache';

/**
 * Unit tests for the ccxt instance cache key.
 *
 * These are the regression guard for a credential-hijack bug: createCacheKey
 * used to key authenticated instances on `apiKey.substring(0, 8)` and ignore
 * the secret entirely, so ANY caller who supplied a matching 8-char prefix (with
 * a junk secret) was handed back the cached instance belonging to whoever got
 * there first — carrying that user's real credentials. Reachable unauthenticated
 * over the live balance stream of that time.
 *
 * Nothing here touches the network: every assertion is on the key string, and
 * the getCCXTInstance cases reject during validation, before any exchange is
 * constructed.
 */

const base: CCXTInstanceConfig = {
  exchangeId: 'binance',
  marketType: 'spot',
  ccxtType: 'regular',
};

describe('createCacheKey — credential isolation', () => {
  it('does NOT collide for distinct credentials sharing an 8-char prefix', () => {
    // Both keys start with the same 8 chars ('AKIAJ7QX'), which is exactly what
    // the old substring(0, 8) key hashed on.
    const victim = createCacheKey({ ...base, apiKey: 'AKIAJ7QX-victim-key', secret: 'victim-secret' });
    const attacker = createCacheKey({ ...base, apiKey: 'AKIAJ7QX-attacker-key', secret: 'attacker-secret' });

    expect(victim).not.toBe(attacker);
  });

  it('does NOT collide when the apiKey is identical but the secret differs', () => {
    // The sharpest form of the bug: the secret was not part of the key at all,
    // so presenting a known apiKey with a junk secret hit the cached instance.
    const real = createCacheKey({ ...base, apiKey: 'same-api-key', secret: 'real-secret' });
    const forged = createCacheKey({ ...base, apiKey: 'same-api-key', secret: 'junk' });

    expect(real).not.toBe(forged);
  });

  it('does NOT collide when only the password differs', () => {
    const a = createCacheKey({ ...base, apiKey: 'k', secret: 's', password: 'pass-a' });
    const b = createCacheKey({ ...base, apiKey: 'k', secret: 's', password: 'pass-b' });

    expect(a).not.toBe(b);
  });

  it('does NOT collide when only the subAccount differs', () => {
    const a = createCacheKey({ ...base, exchangeId: 'cex', apiKey: 'k', secret: 's', subAccount: 'sub-a' });
    const b = createCacheKey({ ...base, exchangeId: 'cex', apiKey: 'k', secret: 's', subAccount: 'sub-b' });
    const c = createCacheKey({ ...base, exchangeId: 'cex', apiKey: 'k', secret: 's' });

    expect(new Set([a, b, c]).size).toBe(3);
  });

  it('does NOT collide across credential field boundaries', () => {
    // ('ab','c') vs ('a','bc') must differ — guards the length-prefixing in the
    // fingerprint against a naive concatenation.
    const a = createCacheKey({ ...base, apiKey: 'ab', secret: 'c' });
    const b = createCacheKey({ ...base, apiKey: 'a', secret: 'bc' });

    expect(a).not.toBe(b);
  });

  it('shares one instance per credential tuple when no scope is set (#97)', () => {
    // One instance per exchange key: the exchange rate-limits per key and ccxt
    // throttles per instance.
    const key = createCacheKey({ ...base, apiKey: 'k', secret: 's' });

    expect(key).toMatch(/:live:c=[0-9a-f]{64}$/);
    expect(key).not.toContain('unscoped');
  });

  it('gives each instance scope its own entry for the same credentials (#97)', () => {
    const creds = { apiKey: 'shared-key', secret: 'shared-secret' };
    const subA = createCacheKey({ ...base, ...creds, instanceScope: 'sso-1:acc-1:sub-a' });
    const subB = createCacheKey({ ...base, ...creds, instanceScope: 'sso-1:acc-1:sub-b' });

    expect(subA).not.toBe(subB);
    expect(subA).not.toBe(createCacheKey({ ...base, ...creds }));
  });

  it('leaks no fragment of the credentials into the key', () => {
    const apiKey = 'AKIAJ7QX-victim-key';
    const secret = 'super-secret-value';
    const password = 'trading-passphrase';
    const subAccount = 'desk-sub-account';
    const key = createCacheKey({ ...base, apiKey, secret, password, subAccount });

    expect(key).not.toContain(secret);
    expect(key).not.toContain(password);
    expect(key).not.toContain(subAccount);
    expect(key).not.toContain(apiKey);
    // Not even the 8-char prefix the old implementation embedded verbatim.
    expect(key).not.toContain(apiKey.substring(0, 8));
  });
});

describe('createCacheKey — legitimate reuse still works', () => {
  it('is stable for the same full credential tuple', () => {
    const config: CCXTInstanceConfig = { ...base, apiKey: 'k', secret: 's' };

    expect(createCacheKey(config)).toBe(createCacheKey({ ...config }));
  });

  it('shares one entry for credential-less public market data', () => {
    expect(createCacheKey(base)).toBe(createCacheKey({ ...base }));
    expect(createCacheKey(base)).toContain('anon');
  });

  it('separates anonymous from authenticated instances', () => {
    expect(createCacheKey(base)).not.toBe(createCacheKey({ ...base, apiKey: 'k', secret: 's' }));
  });

  it('still discriminates exchange, market type, ccxt type and sandbox', () => {
    const keys = new Set([
      createCacheKey(base),
      createCacheKey({ ...base, exchangeId: 'kraken' }),
      createCacheKey({ ...base, marketType: 'futures' }),
      createCacheKey({ ...base, ccxtType: 'pro' }),
      createCacheKey({ ...base, sandbox: true }),
    ]);

    expect(keys.size).toBe(5);
  });

  it.each([
    ['coinbaseadvanced', 'coinbase'],
    ['gateio', 'gate'],
    ['huobi', 'htx'],
  ])('reuses the canonical cache entry for legacy id %s', (legacy, canonical) => {
    expect(canonicalExchangeId(legacy)).toBe(canonical);
    expect(createCacheKey({ ...base, exchangeId: legacy })).toBe(
      createCacheKey({ ...base, exchangeId: canonical }),
    );
  });
});

describe('getCCXTInstance — exchangeId validation', () => {
  // Guards the dynamic `ccxt[config.exchangeId]` lookup: 'constructor' used to
  // resolve to Object, so `new Object(instanceConfig)` was cached as an exchange.
  it.each(['constructor', 'toString', '__proto__', 'valueOf', 'nope-not-an-exchange'])(
    'rejects %s as an exchange id',
    async (exchangeId) => {
      await expect(getCCXTInstance({ ...base, exchangeId })).rejects.toMatchObject({ body: { code: 'NO_PROVIDER' } });
    },
  );

  it('says of an exchange without live streams in ccxt that it has none', async () => {
    await expect(getCCXTInstance({ ...base, exchangeId: 'bitbank', ccxtType: 'pro' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
  });
});

describe('getCCXTInstance: one name for a trade', () => {
  // By default ccxt streams single fills of Binance and reads the aggregated trades over REST: two numberings, so the two cannot be put together (#388).
  it.each(['binance', 'binanceusdm', 'binancecoinm', 'binanceus'])('streams the trades of %s REST answers with', async (exchangeId) => {
    const markets = vi.spyOn(ccxt.binance.prototype, 'loadMarkets').mockResolvedValue({});
    try {
      const binance = await getCCXTInstance({ ...base, exchangeId, ccxtType: 'pro' });
      expect(binance.options.watchTrades).toMatchObject({ name: 'aggTrade' });
      expect(binance.options.watchTradesForSymbols).toMatchObject({ name: 'aggTrade' });
    } finally {
      markets.mockRestore();
    }
  });
});

describe('getCCXTInstance: what an exchange wants with every order', () => {
  it('gives Bitvavo the number of the terminal, without which ccxt sends no order (#445)', async () => {
    const markets = vi.spyOn(ccxt.bitvavo.prototype, 'loadMarkets').mockResolvedValue({});
    try {
      const bitvavo = await getCCXTInstance({ ...base, exchangeId: 'bitvavo' });
      bitvavo.setMarkets([{ id: 'BTC-EUR', symbol: 'BTC/EUR', base: 'BTC', quote: 'EUR', type: 'spot', spot: true, precision: { amount: 1e-8, price: 1 }, limits: {} }]);
      const operatorId = expect.any(Number);
      expect(bitvavo.createOrderRequest('BTC/EUR', 'limit', 'buy', 1, 40_000)).toMatchObject({ market: 'BTC-EUR', operatorId });
      expect(bitvavo.cancelOrderRequest('1', 'BTC/EUR')).toMatchObject({ orderId: '1', operatorId });
    } finally {
      markets.mockRestore();
    }
  });

  it('sends orders to Hyperliquid without the fee and the referral of ccxt', async () => {
    const markets = vi.spyOn(ccxt.hyperliquid.prototype, 'loadMarkets').mockResolvedValue({});
    try {
      const hyperliquid = await getCCXTInstance({ ...base, exchangeId: 'hyperliquid', marketType: 'futures' });
      const signed: unknown[] = [];
      hyperliquid.signUserSignedAction = hyperliquid.signL1Action = () => ({});
      hyperliquid.checkRequiredCredentials = () => true;
      hyperliquid.isUnifiedEnabled = async () => false;
      hyperliquid.privatePostExchange = async (request: { action: unknown }) => void signed.push(request.action);
      await hyperliquid.initializeClient();
      expect(signed).toMatchObject([{ type: 'approveBuilderFee', maxFeeRate: '0%' }]);
      hyperliquid.setMarkets([{ id: '0', baseId: '0', symbol: 'BTC/USDC:USDC', base: 'BTC', quote: 'USDC', settle: 'USDC', type: 'swap', swap: true, spot: false, contract: true, linear: true, precision: { amount: 1e-5, price: 1 }, limits: {}, info: {} }]);
      const request = hyperliquid.createOrdersRequest([{ symbol: 'BTC/USDC:USDC', type: 'limit', side: 'buy', amount: 1, price: 50_000, params: {} }]);
      expect(request.action.builder.f).toBe(0);
    } finally {
      markets.mockRestore();
    }
  });
});

describe('peekCCXTInstance', () => {
  it('returns undefined without creating an instance, and returns the cached pro instance once created', async () => {
    const proConfig: CCXTInstanceConfig = {
      exchangeId: 'bitvavo',
      marketType: 'spot',
      ccxtType: 'pro',
      apiKey: 'peek-test-key',
      secret: 'peek-test-secret',
    };
    expect(peekCCXTInstance(proConfig)).toBeUndefined();

    const markets = vi.spyOn(ccxt.pro.bitvavo.prototype, 'loadMarkets').mockResolvedValue({});
    try {
      const created = await getCCXTInstance(proConfig);
      expect(peekCCXTInstance(proConfig)).toBe(created);
      expect(peekCCXTInstance({ ...proConfig, ccxtType: 'regular' })).toBeUndefined();
      expect(peekCCXTInstance({ ...proConfig, secret: 'other-secret' })).toBeUndefined();
    } finally {
      markets.mockRestore();
    }
  });
});
