import { readFileSync } from 'node:fs';
import ccxt from 'ccxt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listTransferAccounts, readTransferBalances, runTransfer } from './transfers';

/**
 * Isolated margin balances per pair and isolated wallet transfers on ccxt (#468, #497).
 *
 * The real ccxt classes run here with only their HTTP transport replaced, checking
 * the exact endpoints, query parameters and bodies sent for Binance, Bitget
 * (classic + UTA refusal) and KuCoin (classic + UTA).
 */

const ccxtInstance = { current: null as unknown };
const getCCXTInstance = vi.fn(async () => ccxtInstance.current);
vi.mock('../services/ccxtCache', () => ({ getCCXTInstance }));

const { ccxtProviderFactory } = await import('./ccxtProvider');

const MARKETS: Record<string, unknown[]> = JSON.parse(
  readFileSync(new URL('../testing/ccxtMarkets.json', import.meta.url), 'utf8'),
);
const CURRENCIES = Object.fromEntries(
  ['BTC', 'ETH', 'USDT', 'USDC'].map((code) => [code, { id: code, code, precision: 1e-8 }]),
);
const KEYS = { apiKey: 'test', secret: 'dGVzdA==', password: 'test', uid: '1' };

interface Sent {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

function makeMarkets(id: string) {
  const base = structuredClone(MARKETS[id]) as Array<Record<string, unknown>>;
  const btcSpot = base.find((m) => m.symbol === 'BTC/USDT');
  if (btcSpot) {
    const ethId = id === 'kucoin' ? 'ETH-USDT' : 'ETHUSDT';
    base.push({
      ...structuredClone(btcSpot),
      id: ethId,
      lowercaseId: ethId.toLowerCase(),
      symbol: 'ETH/USDT',
      base: 'ETH',
      baseId: 'ETH',
    });
  }
  return base;
}

function offline(
  id: 'binance' | 'bitget' | 'kucoin',
  handler: (req: Sent) => { status?: number; json: unknown },
  opts: { uta?: boolean; accountMode?: 'uta' | 'classic' } = {},
) {
  const ExchangeCtor = (ccxt as unknown as Record<string, new (cfg: Record<string, unknown>) => any>)[id];
  const options: Record<string, unknown> = { defaultType: 'margin', unifiedAccount: false };
  if (opts.uta !== undefined) options.uta = opts.uta;
  const ex = new ExchangeCtor({ ...KEYS, enableRateLimit: false, options });
  ex.setMarkets(makeMarkets(id), structuredClone(CURRENCIES));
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
    const req: Sent = { method: init.method, path: url.pathname, body };
    sent.push(req);
    if (url.pathname === '/api/v3/account/settings') {
      if (opts.accountMode === 'uta') return new Response(JSON.stringify({ code: '00000', data: {} }), { status: 200 });
      return new Response(JSON.stringify({ code: '40000', msg: 'not uta' }), { status: 400 });
    }
    if (url.pathname === '/api/ua/v2/account/mode') {
      return new Response(
        JSON.stringify({ code: '200000', data: { selfAccountMode: opts.accountMode === 'uta' ? 'UNIFIED' : 'CLASSIC' } }),
        { status: 200 },
      );
    }
    const out = handler(req);
    return new Response(JSON.stringify(out.json), { status: out.status ?? 200 });
  };
  ccxtInstance.current = ex;
  return { ex, sent };
}

const providerFor = (exchangeId: string, marketType = 'margin') =>
  ccxtProviderFactory.create({ exchangeId, marketType });

beforeEach(() => {
  getCCXTInstance.mockClear();
});

describe('isolated margin balances per pair (#497)', () => {
  it('binance: reads free, used, total, borrowed and interest per pair without merging across pairs', async () => {
    const payload = {
      assets: [
        {
          symbol: 'BTCUSDT',
          baseAsset: { asset: 'BTC', free: '0.5', locked: '0.1', totalAsset: '0.6', borrowed: '0.2', interest: '0.001' },
          quoteAsset: { asset: 'USDT', free: '1000', locked: '200', totalAsset: '1200', borrowed: '0', interest: '0' },
        },
        {
          symbol: 'ETHUSDT',
          baseAsset: { asset: 'ETH', free: '0', locked: '0', totalAsset: '0', borrowed: '1.5', interest: '0.005' },
          quoteAsset: { asset: 'USDT', free: '50', locked: '0', totalAsset: '50', borrowed: '0', interest: '0' },
        },
      ],
    };
    const { sent } = offline('binance', () => ({ json: payload }));
    const inst = await providerFor('binance');

    const all = await inst.fetchIsolatedBalances!();
    expect(sent[0]).toMatchObject({ method: 'GET', path: '/sapi/v1/margin/isolated/account' });
    expect(sent[0]!.body).not.toHaveProperty('symbols');
    expect(all.pairs).toEqual([
      {
        symbol: 'BTC/USDT',
        balances: [
          { currency: 'BTC', free: 0.5, used: 0.1, total: 0.6, borrowed: 0.2, interest: 0.001 },
          { currency: 'USDT', free: 1000, used: 200, total: 1200, borrowed: 0, interest: 0 },
        ],
      },
      {
        symbol: 'ETH/USDT',
        balances: [
          { currency: 'ETH', free: 0, used: 0, total: 0, borrowed: 1.5, interest: 0.005 },
          { currency: 'USDT', free: 50, used: 0, total: 50, borrowed: 0, interest: 0 },
        ],
      },
    ]);

    const one = await inst.fetchIsolatedBalances!('BTC/USDT');
    expect(sent[1]).toMatchObject({ method: 'GET', path: '/sapi/v1/margin/isolated/account', body: { symbols: 'BTCUSDT' } });
    expect(one.pairs).toEqual([all.pairs[0]]);

    await expect(inst.fetchIsolatedBalances!('DOGE/USDT')).rejects.toMatchObject({ body: { code: 'BAD_SYMBOL' } });
    expect(sent).toHaveLength(2);
  });

  it('bitget classic: reads per-pair available, frozen, totalAmount, borrow and interest and sends exchange market id', async () => {
    const rows = [
      { symbol: 'BTCUSDT', coin: 'BTC', available: '0.5', frozen: '0.1', totalAmount: '0.6', borrow: '0.2', interest: '0.001' },
      { symbol: 'BTCUSDT', coin: 'USDT', available: '1000', frozen: '250', totalAmount: '1250', borrow: '0', interest: '0' },
      { symbol: 'ETHUSDT', coin: 'USDT', available: '75', frozen: '0', totalAmount: '75', borrow: '10', interest: '0.02' },
    ];
    const { sent } = offline(
      'bitget',
      (req) => ({
        json: {
          code: '00000',
          data: req.body.symbol ? rows.filter((r) => r.symbol === req.body.symbol) : rows,
        },
      }),
      { uta: false },
    );
    const inst = await providerFor('bitget');

    const all = await inst.fetchIsolatedBalances!();
    expect(sent[0]).toMatchObject({ method: 'GET', path: '/api/v2/margin/isolated/account/assets' });
    expect(sent[0]!.body).not.toHaveProperty('symbol');
    expect(all.pairs).toEqual([
      {
        symbol: 'BTC/USDT',
        balances: [
          { currency: 'BTC', free: 0.5, used: 0.1, total: 0.6, borrowed: 0.2, interest: 0.001 },
          { currency: 'USDT', free: 1000, used: 250, total: 1250, borrowed: 0, interest: 0 },
        ],
      },
      {
        symbol: 'ETH/USDT',
        balances: [{ currency: 'USDT', free: 75, used: 0, total: 75, borrowed: 10, interest: 0.02 }],
      },
    ]);

    const one = await inst.fetchIsolatedBalances!('BTC/USDT');
    expect(sent[1]).toMatchObject({ method: 'GET', path: '/api/v2/margin/isolated/account/assets', body: { symbol: 'BTCUSDT' } });
    expect(one.pairs).toEqual([all.pairs[0]]);
  });

  it('bitget unified (explicit and auto-detected): refuses isolated balances with NOT_SUPPORTED', async () => {
    for (const opts of [{ uta: true }, { uta: undefined, accountMode: 'uta' as const }]) {
      const { sent } = offline('bitget', () => ({ json: { code: '00000', data: [] } }), opts);
      const inst = await providerFor('bitget');
      await expect(inst.fetchIsolatedBalances!('BTC/USDT')).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('Bitget unified') },
      });
      expect(sent.filter((r) => r.path !== '/api/v3/account/settings')).toEqual([]);
    }
  });

  it('kucoin classic and UTA: reads isolated balances per pair without leaking symbol onto the query string', async () => {
    const classic = offline(
      'kucoin',
      () => ({
        json: {
          code: '200000',
          data: {
            assets: [
              {
                symbol: 'BTC-USDT',
                baseAsset: {
                  currency: 'BTC',
                  available: '0.4',
                  hold: '0.1',
                  total: '0.5',
                  liability: '0.1505',
                  liabilityPrincipal: '0.15',
                  liabilityInterest: '0.0005',
                },
                quoteAsset: {
                  currency: 'USDT',
                  available: '800',
                  hold: '0',
                  total: '800',
                  liability: '0',
                  liabilityPrincipal: '0',
                  liabilityInterest: '0',
                },
              },
              {
                symbol: 'ETH-USDT',
                baseAsset: {
                  currency: 'ETH',
                  available: '2',
                  hold: '0',
                  total: '2',
                  liability: '0',
                  liabilityPrincipal: '0',
                  liabilityInterest: '0',
                },
                quoteAsset: {
                  currency: 'USDT',
                  available: '20',
                  hold: '0',
                  total: '20',
                  liability: '0',
                  liabilityPrincipal: '0',
                  liabilityInterest: '0',
                },
              },
            ],
          },
        },
      }),
      { uta: false },
    );
    const classicInst = await providerFor('kucoin');
    const oneClassic = await classicInst.fetchIsolatedBalances!('BTC/USDT');
    expect(classic.sent).toEqual([{ method: 'GET', path: '/api/v3/isolated/accounts', body: {} }]);
    expect(oneClassic.pairs).toEqual([
      {
        symbol: 'BTC/USDT',
        balances: [
          { currency: 'BTC', free: 0.4, used: 0.1, total: 0.5, borrowed: 0.15, interest: 0.0005 },
          { currency: 'USDT', free: 800, used: 0, total: 800, borrowed: 0, interest: 0 },
        ],
      },
    ]);

    const uta = offline(
      'kucoin',
      () => ({
        json: {
          code: '200000',
          data: {
            accounts: [
              {
                accountType: 'ISOLATED',
                accountSubtype: 'BTC-USDT',
                currencies: [
                  { currency: 'BTC', available: '0.3', hold: '0.05', balance: '0.35', liability: '0.1' },
                  { currency: 'USDT', available: '500', hold: '0', balance: '500', liability: '0', interest: '0' },
                ],
              },
            ],
          },
        },
      }),
      { uta: true },
    );
    const utaInst = await providerFor('kucoin');
    const allUta = await utaInst.fetchIsolatedBalances!();
    expect(uta.sent).toEqual([{ method: 'GET', path: '/api/ua/v2/account/balance', body: { accountType: 'ISOLATED' } }]);
    expect(allUta.pairs).toEqual([
      {
        symbol: 'BTC/USDT',
        balances: [
          { currency: 'BTC', free: 0.3, used: 0.05, total: 0.35, borrowed: 0.1, interest: null },
          { currency: 'USDT', free: 500, used: 0, total: 500, borrowed: 0, interest: 0 },
        ],
      },
    ]);
  });

  it.each(['bybit', 'okx', 'gate', 'binanceusdm', 'kucoinfutures'] as const)(
    '%s: refuses isolated margin balances before creating a ccxt instance',
    async (id) => {
      const inst = await providerFor(id);
      await expect(inst.fetchIsolatedBalances!('BTC/USDT')).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
      await expect(inst.trading!.fetchTransferBalances!('isolated', 'BTC/USDT')).rejects.toMatchObject({
        body: { code: 'NOT_SUPPORTED' },
      });
      expect(getCCXTInstance).not.toHaveBeenCalled();
    },
  );
});

describe('isolated margin transfers on Binance, Bitget and KuCoin (#497)', () => {
  it('binance: transfers into and out of one isolated pair and reads free balance of that pair only', async () => {
    const { ex, sent } = offline('binance', (req) => {
      if (req.path === '/sapi/v1/margin/isolated/account') {
        return {
          json: {
            assets: [
              {
                symbol: 'BTCUSDT',
                baseAsset: { asset: 'BTC', free: '0.25', locked: '0.1', totalAsset: '0.35', borrowed: '0', interest: '0' },
                quoteAsset: { asset: 'USDT', free: '400', locked: '0', totalAsset: '400', borrowed: '0', interest: '0' },
              },
            ],
          },
        };
      }
      return { json: { tranId: 555 } };
    });

    const free = await readTransferBalances(ex, 'isolated', 'BTC/USDT');
    expect(free).toEqual({ BTC: 0.25, USDT: 400 });

    const inSpot = await runTransfer(ex, { code: 'USDT', amount: 100, fromAccount: 'spot', toAccount: 'isolated', symbol: 'BTC/USDT' });
    const outSpot = await runTransfer(ex, { code: 'USDT', amount: 50, fromAccount: 'isolated', toAccount: 'spot', symbol: 'BTC/USDT' });
    const inCross = await runTransfer(ex, { code: 'USDT', amount: 25, fromAccount: 'cross', toAccount: 'isolated', symbol: 'BTC/USDT' });
    const outCross = await runTransfer(ex, { code: 'USDT', amount: 10, fromAccount: 'isolated', toAccount: 'cross', symbol: 'BTC/USDT' });

    expect(inSpot).toMatchObject({ id: '555', code: 'USDT', amount: 100, fromAccount: 'spot', toAccount: 'isolated', symbol: 'BTC/USDT' });
    expect(outSpot).toMatchObject({ fromAccount: 'isolated', toAccount: 'spot', symbol: 'BTC/USDT' });
    expect(inCross).toMatchObject({ fromAccount: 'cross', toAccount: 'isolated', symbol: 'BTC/USDT' });
    expect(outCross).toMatchObject({ fromAccount: 'isolated', toAccount: 'cross', symbol: 'BTC/USDT' });

    const transfers = sent.filter((r) => r.path === '/sapi/v1/asset/transfer');
    expect(transfers.map((t) => ({ type: t.body.type, fromSymbol: t.body.fromSymbol, toSymbol: t.body.toSymbol, asset: t.body.asset, amount: t.body.amount }))).toEqual([
      { type: 'MAIN_ISOLATED_MARGIN', fromSymbol: undefined, toSymbol: 'BTCUSDT', asset: 'USDT', amount: '100' },
      { type: 'ISOLATED_MARGIN_MAIN', fromSymbol: 'BTCUSDT', toSymbol: undefined, asset: 'USDT', amount: '50' },
      { type: 'MARGIN_ISOLATEDMARGIN', fromSymbol: undefined, toSymbol: 'BTCUSDT', asset: 'USDT', amount: '25' },
      { type: 'ISOLATEDMARGIN_MARGIN', fromSymbol: 'BTCUSDT', toSymbol: undefined, asset: 'USDT', amount: '10' },
    ]);
  });

  it('bitget classic transfers into and out of isolated_margin with symbol; UTA refuses', async () => {
    const { ex, sent } = offline(
      'bitget',
      () => ({ json: { code: '00000', data: { transferId: 'bg-1' } } }),
      { uta: false },
    );

    const into = await runTransfer(ex, { code: 'USDT', amount: 100, fromAccount: 'spot', toAccount: 'isolated', symbol: 'BTC/USDT' });
    const outOf = await runTransfer(ex, { code: 'USDT', amount: 40, fromAccount: 'isolated', toAccount: 'spot', symbol: 'BTC/USDT' });
    expect(into).toMatchObject({ id: 'bg-1', symbol: 'BTC/USDT' });
    expect(outOf).toMatchObject({ id: 'bg-1', symbol: 'BTC/USDT' });
    expect(sent).toEqual([
      { method: 'POST', path: '/api/v2/spot/wallet/transfer', body: { fromType: 'spot', toType: 'isolated_margin', coin: 'USDT', amount: 100, symbol: 'BTCUSDT' } },
      { method: 'POST', path: '/api/v2/spot/wallet/transfer', body: { fromType: 'isolated_margin', toType: 'spot', coin: 'USDT', amount: 40, symbol: 'BTCUSDT' } },
    ]);

    const uta = offline('bitget', () => ({ json: { code: '00000', data: {} } }), { uta: true });
    expect(listTransferAccounts(uta.ex).accounts.some((a) => a.id === 'isolated')).toBe(false);
    await expect(runTransfer(uta.ex, { code: 'USDT', amount: 10, fromAccount: 'spot', toAccount: 'isolated', symbol: 'BTC/USDT' })).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED' },
    });
    expect(uta.sent).toEqual([]);
  });

  it('kucoin classic and UTA pass the market id so ccxt sets toAccountTag/fromAccountTag', async () => {
    const classic = offline('kucoin', () => ({ json: { code: '200000', data: { orderId: 'kc-1' } } }), { uta: false });
    await runTransfer(classic.ex, { code: 'USDT', amount: 100, fromAccount: 'spot', toAccount: 'isolated', symbol: 'BTC/USDT' });
    await runTransfer(classic.ex, { code: 'USDT', amount: 30, fromAccount: 'isolated', toAccount: 'spot', symbol: 'BTC/USDT' });
    expect(classic.sent.map((r) => ({ method: r.method, path: r.path, from: r.body.fromAccountType, to: r.body.toAccountType, fromTag: r.body.fromAccountTag, toTag: r.body.toAccountTag }))).toEqual([
      { method: 'POST', path: '/api/v3/accounts/universal-transfer', from: 'TRADE', to: 'ISOLATED', fromTag: undefined, toTag: 'BTC-USDT' },
      { method: 'POST', path: '/api/v3/accounts/universal-transfer', from: 'ISOLATED', to: 'TRADE', fromTag: 'BTC-USDT', toTag: undefined },
    ]);

    const uta = offline('kucoin', () => ({ json: { code: '200000', data: { orderId: 'kc-2' } } }), { uta: true });
    await runTransfer(uta.ex, { code: 'USDT', amount: 100, fromAccount: 'spot', toAccount: 'isolated', symbol: 'BTC/USDT' });
    await runTransfer(uta.ex, { code: 'USDT', amount: 30, fromAccount: 'isolated', toAccount: 'spot', symbol: 'BTC/USDT' });
    expect(uta.sent.map((r) => ({ method: r.method, path: r.path, from: r.body.fromAccountType, to: r.body.toAccountType, fromTag: r.body.fromAccountTag, toTag: r.body.toAccountTag }))).toEqual([
      { method: 'POST', path: '/api/ua/v2/account/transfer', from: 'SPOT', to: 'ISOLATED', fromTag: 'DEFAULT', toTag: 'BTC-USDT' },
      { method: 'POST', path: '/api/ua/v2/account/transfer', from: 'ISOLATED', to: 'SPOT', fromTag: 'BTC-USDT', toTag: 'DEFAULT' },
    ]);
  });
});
