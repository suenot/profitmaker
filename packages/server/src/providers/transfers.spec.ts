import { describe, it, expect, vi } from 'vitest';
import ccxt from 'ccxt';
import type { ServerProviderFactory } from '@profitmaker/types';
import { fromServerFactory } from '../market/adapter';
import { sentOnceError } from '../market/errors';
import {
  balanceParamsFor,
  labelOf,
  listTransferAccounts,
  readTransferBalances,
  resolveBalanceParams,
  runTransfer,
  toTransferResult,
  validateTransfer,
} from './transfers';

/**
 * #49: wallet lists come from ccxt's own exchange classes (offline, no network),
 * so a ccxt upgrade that renames accounts shows up here. The transfer itself is
 * only ever called on fakes.
 */

const ids = (id: string) => listTransferAccounts(new (ccxt as any)[id]()).accounts.map(a => a.id);

describe('listTransferAccounts', () => {
  it('folds binance aliases into one entry per wallet', () => {
    const r = listTransferAccounts(new (ccxt as any).binance());
    expect(r.supported).toBe(true);
    expect(r.accounts).toEqual([
      { id: 'spot', label: 'Spot' },
      { id: 'funding', label: 'Funding' },
      { id: 'linear', label: 'USD-margined futures' },
      { id: 'inverse', label: 'Coin-margined futures' },
      { id: 'cross', label: 'Cross margin' },
      { id: 'isolated', label: 'Isolated margin', needsSymbol: true },
      { id: 'option', label: 'Options' },
    ]);
  });

  it('marks isolated margin as needing a symbol on bitget and kucoin', () => {
    for (const id of ['bitget', 'kucoin'] as const) {
      const isolated = listTransferAccounts(new (ccxt as any)[id]()).accounts.find(a => a.id === 'isolated');
      expect(isolated).toEqual({ id: 'isolated', label: 'Isolated margin', needsSymbol: true });
    }
  });

  it('shows okx as its two real wallets', () => {
    expect(ids('okx')).toEqual(['trading', 'funding']);
  });

  it('keeps the bybit unified and funding wallets', () => {
    expect(ids('bybit')).toEqual(expect.arrayContaining(['unified', 'funding', 'spot', 'contract']));
  });

  it('is not supported without named wallets', () => {
    const r = listTransferAccounts({ has: { transfer: true }, options: {} });
    expect(r).toEqual({ supported: false, accounts: [] });
  });

  it('is not supported when ccxt has no transfer for the exchange', () => {
    const r = listTransferAccounts({ has: { transfer: false }, options: { accountsByType: { spot: 'A', funding: 'B' } } });
    expect(r.supported).toBe(false);
    expect(r.accounts).toHaveLength(2);
  });

  it('tells apart two wallets that would share a label', () => {
    const r = listTransferAccounts({ has: { transfer: true }, options: { accountsByType: { future: 'A', futures: 'B' } } });
    expect(r.accounts.map(a => a.label)).toEqual(['Futures (future)', 'Futures (futures)']);
  });
});

describe('labelOf', () => {
  it('names unknown keys readably', () => {
    expect(labelOf('copy_trading')).toBe('Copy trading');
    expect(labelOf('linear')).toBe('USD-margined futures');
  });
});

describe('balanceParamsFor', () => {
  it('maps wallet names to fetchBalance params', () => {
    expect(balanceParamsFor('linear')).toEqual({ type: 'swap', subType: 'linear' });
    expect(balanceParamsFor('inverse')).toEqual({ type: 'swap', subType: 'inverse' });
    expect(balanceParamsFor('cross')).toEqual({ type: 'margin', marginMode: 'cross' });
    expect(balanceParamsFor('isolated')).toEqual({ type: 'margin', marginMode: 'isolated' });
    expect(balanceParamsFor('funding')).toEqual({ type: 'funding' });
    expect(balanceParamsFor('unified')).toEqual({ type: 'unified' });
  });
});

describe('resolveBalanceParams for wallet: cross', () => {
  const cross = balanceParamsFor('cross');

  function offlineCcxt(
    id: 'binance' | 'bybit' | 'okx' | 'gate',
    options: Record<string, unknown>,
    respond: (url: URL) => unknown,
  ) {
    const sent: Array<{ method: string; path: string; search: string }> = [];
    const ex = new (ccxt as any)[id]({
      apiKey: 'k',
      secret: 'dGVzdA==',
      password: 'p',
      enableRateLimit: false,
      options: { defaultType: 'margin', ...options },
      fetchImplementation: async (address: string, init?: { method?: string }) => {
        const url = new URL(address);
        sent.push({ method: init?.method ?? 'GET', path: url.pathname, search: url.search });
        return new Response(JSON.stringify(respond(url)), { status: 200 });
      },
    });
    ex.markets = {
      'BTC/USDT': {
        id: id === 'gate' ? 'BTC_USDT' : id === 'okx' ? 'BTC-USDT' : 'BTCUSDT',
        symbol: 'BTC/USDT',
        base: 'BTC',
        quote: 'USDT',
        spot: true,
        margin: true,
        active: true,
      },
    };
    ex.currencies = {};
    return { ex, sent };
  }

  it('passes { type: margin, marginMode: cross } unchanged on Binance and hits /sapi/v1/margin/account', async () => {
    const { ex, sent } = offlineCcxt('binance', {}, () => ({ userAssets: [] }));
    const resolved = await resolveBalanceParams(ex, cross);
    expect(resolved).toEqual({ type: 'margin', marginMode: 'cross' });
    await ex.fetchBalance(resolved);
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /sapi/v1/margin/account']);
  });

  it('passes { type: margin, marginMode: cross } unchanged on Bybit UTA and hits wallet-balance?accountType=UNIFIED', async () => {
    const { ex, sent } = offlineCcxt(
      'bybit',
      { enableUnifiedMargin: false, enableUnifiedAccount: true, unifiedMarginStatus: 6 },
      () => ({ retCode: 0, result: { list: [] } }),
    );
    const resolved = await resolveBalanceParams(ex, cross);
    expect(resolved).toEqual({ type: 'margin', marginMode: 'cross' });
    await ex.fetchBalance(resolved);
    expect(sent).toEqual([{ method: 'GET', path: '/v5/account/wallet-balance', search: '?accountType=UNIFIED' }]);
  });

  it('normalizes OKX cross balance params to { type: trading } with no leaked marginMode query param', async () => {
    const { ex, sent } = offlineCcxt('okx', {}, () => ({ code: '0', data: [{ details: [] }] }));
    const resolved = await resolveBalanceParams(ex, cross);
    expect(resolved).toEqual({ type: 'trading' });
    await ex.fetchBalance(resolved);
    expect(sent).toEqual([{ method: 'GET', path: '/api/v5/account/balance', search: '' }]);
  });

  it('normalizes Gate unified cross balance params to { unifiedAccount: true } with no leaked type/marginMode query params', async () => {
    const { ex, sent } = offlineCcxt('gate', { unifiedAccount: true }, () => ({ balances: {} }));
    const resolved = await resolveBalanceParams(ex, cross);
    expect(resolved).toEqual({ unifiedAccount: true });
    await ex.fetchBalance(resolved);
    expect(sent).toEqual([{ method: 'GET', path: '/api/v4/unified/accounts', search: '' }]);
  });

  it('auto-detects Gate unified status via loadUnifiedStatus() and routes classic Gate to /api/v4/margin/cross/accounts', async () => {
    const unified = offlineCcxt('gate', {}, (u) => (u.pathname.endsWith('/account/detail') ? { key: { mode: 2 } } : { balances: {} }));
    const unifiedParams = await resolveBalanceParams(unified.ex, cross);
    expect(unifiedParams).toEqual({ unifiedAccount: true });
    await unified.ex.fetchBalance(unifiedParams);
    expect(unified.sent).toEqual([
      { method: 'GET', path: '/api/v4/account/detail', search: '' },
      { method: 'GET', path: '/api/v4/unified/accounts', search: '' },
    ]);

    const classic = offlineCcxt('gate', { unifiedAccount: false }, () => ({ balances: {} }));
    const classicParams = await resolveBalanceParams(classic.ex, cross);
    expect(classicParams).toEqual({ type: 'spot', marginMode: 'cross' });
    await classic.ex.fetchBalance(classicParams);
    expect(classic.sent).toEqual([{ method: 'GET', path: '/api/v4/margin/cross/accounts', search: '' }]);
  });

  it('applies resolveBalanceParams inside readTransferBalances for cross wallets', async () => {
    const fetchBalance = vi.fn(async () => ({ free: { USDT: 250 } }));
    const out = await readTransferBalances({ id: 'okx', fetchBalance }, 'cross');
    expect(fetchBalance).toHaveBeenCalledWith({ type: 'trading' });
    expect(out).toEqual({ USDT: 250 });
  });
});

describe('readTransferBalances', () => {
  it('keeps positive free amounts and asks for the right wallet', async () => {
    const fetchBalance = vi.fn(async () => ({ free: { USDT: 120.5, BTC: 0, ETH: '0.25', XRP: null } }));
    const out = await readTransferBalances({ fetchBalance }, 'linear');
    expect(fetchBalance).toHaveBeenCalledWith({ type: 'swap', subType: 'linear' });
    expect(out).toEqual({ USDT: 120.5, ETH: 0.25 });
  });

  it('answers an empty map when the wallet is empty', async () => {
    expect(await readTransferBalances({ fetchBalance: async () => ({}) }, 'spot')).toEqual({});
  });
});

const accounts = {
  supported: true,
  accounts: [
    { id: 'spot', label: 'Spot' },
    { id: 'linear', label: 'USD-margined futures' },
    { id: 'isolated', label: 'Isolated margin', needsSymbol: true },
  ],
};
const ok = { code: 'USDT', amount: 10, fromAccount: 'spot', toAccount: 'linear' };

describe('validateTransfer', () => {
  it('passes a well-formed request', () => {
    expect(validateTransfer(ok, accounts)).toBeNull();
    expect(validateTransfer({ ...ok, toAccount: 'isolated', symbol: 'BTC/USDT' }, accounts)).toBeNull();
    expect(validateTransfer({ ...ok, fromAccount: 'isolated', toAccount: 'spot', symbol: 'BTC/USDT' }, accounts)).toBeNull();
  });

  it('rejects bad requests with a readable reason', () => {
    expect(validateTransfer(ok, { ...accounts, supported: false })).toMatch(/does not support transfers/);
    expect(validateTransfer({ ...ok, code: ' ' }, accounts)).toBe('Currency is required');
    expect(validateTransfer({ ...ok, amount: 0 }, accounts)).toBe('Amount must be greater than zero');
    expect(validateTransfer({ ...ok, amount: Number.NaN }, accounts)).toBe('Amount must be greater than zero');
    expect(validateTransfer({ ...ok, toAccount: 'spot' }, accounts)).toBe('Source and target accounts must differ');
    expect(validateTransfer({ ...ok, fromAccount: 'margin' }, accounts)).toBe('Unknown account: margin');
    expect(validateTransfer({ ...ok, toAccount: 'option' }, accounts)).toBe('Unknown account: option');
    expect(validateTransfer({ ...ok, toAccount: 'isolated' }, accounts)).toMatch(/symbol is required/i);
    expect(validateTransfer({ ...ok, symbol: 'BTC/USDT' }, accounts)).toMatch(/only valid for isolated/i);
  });
});

describe('toTransferResult', () => {
  it('converts the exchange answer, time in microseconds', () => {
    expect(toTransferResult({ id: 123, status: 'ok', currency: 'USDT', amount: 10, timestamp: 1_797_389_065_997 }, ok)).toEqual({
      id: '123',
      status: 'ok',
      code: 'USDT',
      amount: 10,
      fromAccount: 'spot',
      toAccount: 'linear',
      timestampUs: 1_797_389_065_997_000,
    });
  });

  it('falls back to the request when the exchange says little', () => {
    expect(toTransferResult(undefined, ok)).toEqual({ ...ok, id: undefined, status: undefined, timestampUs: undefined });
  });
});

describe('runTransfer', () => {
  it('hands the request to ccxt transfer() as is', async () => {
    const transfer = vi.fn(async () => ({ id: 'T1', status: 'ok' }));
    const res = await runTransfer({ transfer }, ok);
    expect(transfer).toHaveBeenCalledWith('USDT', 10, 'spot', 'linear');
    expect(res).toMatchObject({ id: 'T1', status: 'ok', code: 'USDT', amount: 10 });
  });

  it('returns NOT_SUPPORTED through the adapter when Bitget unified omits isolated', async () => {
    const ex = new (ccxt as any).bitget({ options: { uta: true } });
    expect(listTransferAccounts(ex).accounts.some((a) => a.id === 'isolated')).toBe(false);
    const transfer = vi.fn(async () => ({ id: 'never' }));
    const factory: ServerProviderFactory = {
      id: 'stub-bitget',
      displayName: 'Stub Bitget',
      supportedExchanges: ['bitget'],
      priority: 1,
      capabilities: { markets: ['spot', 'margin'], trading: true },
      create: () => ({
        fetchTicker: async () => ({}),
        fetchOrderBook: async () => ({}),
        fetchTrades: async () => [],
        fetchOHLCV: async () => [],
        fetchBalance: async () => ({}),
        getCapabilities: async () => ({ has: {}, symbols: [], markets: [], timeframes: [] }),
        getMarket: async () => null,
        watch: async () => {
          throw new Error('not used');
        },
        supportsWatch: () => false,
        transferAccounts: async () => listTransferAccounts(ex),
        trading: {
          createOrder: async () => ({}),
          cancelOrder: async () => ({}),
          fetchOpenOrders: async () => [],
          fetchOrders: async () => [],
          fetchPositions: async () => [],
          fetchMyTrades: async () => [],
          fetchLedger: async () => [],
          leverageMarkets: async () => [],
          fetchLeverages: async () => [],
          setLeverage: async () => ({ success: false, message: '', symbol: '', leverage: 0 }),
          transfer: (req) => runTransfer({ ...ex, transfer }, req),
        },
      }),
    };
    const provider = fromServerFactory(factory, { kind: 'builtin', allExchanges: () => ['bitget'] });
    const req = {
      exchange: 'bitget',
      market: 'spot' as const,
      accountId: 'a1',
      config: { exchangeId: 'bitget' },
      currency: 'USDT',
      amount: 10,
      from: 'spot',
      to: 'isolated',
      symbol: 'BTC/USDT',
    };
    await expect(provider.account!.transfer!(req)).rejects.toMatchObject({
      body: { code: 'NOT_SUPPORTED', message: expect.stringContaining('Bitget unified') },
    });
    expect(transfer).not.toHaveBeenCalled();
  });

  it('keeps Bitget account-mode probe failures retryable and not sent before transfer dispatch', async () => {
    const ex = {
      id: 'bitget',
      name: 'Bitget',
      options: {} as Record<string, unknown>,
      privateUtaGetV3AccountSettings: vi.fn(async () => {
        throw new ccxt.NetworkError('connection reset');
      }),
    };
    const transfer = vi.fn(async () => ({ id: 'never' }));
    const caught = await runTransfer(
      { ...ex, transfer },
      { code: 'USDT', amount: 10, fromAccount: 'spot', toAccount: 'isolated', symbol: 'BTC/USDT' },
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(transfer).not.toHaveBeenCalled();
    expect(ex.options.uta).toBeUndefined();
    const mapped = sentOnceError(caught, 'account.transfer');
    expect(mapped.body).toMatchObject({
      code: 'CONFLICT',
      retryable: true,
      message: expect.stringContaining('The transfer was not sent.'),
    });
    expect(mapped.body.outcome).toBeUndefined();
  });
});
