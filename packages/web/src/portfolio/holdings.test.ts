import { describe, expect, it } from 'vitest';
import type { Balances, ExchangeAccount } from '@profitmaker/types/contract';
import { walletAbsent, assetRows, holdingsOf, sameWallet, type WalletRead } from './holdings';
import { ApiError } from '../server/http';

const acc = (id: string, label: string | null = 'Main', exchange = 'binance'): ExchangeAccount => ({ id, exchange, label, read_only: false, access_level: 'trade', shared: false });
const bal = (rows: [string, number, number?][]): Balances =>
  ({ account_id: 'x', exchange: 'binance', wallet: null, ts_us: 1, ts_precision: 'ms', balances: rows.map(([currency, total, used = 0]) => ({ currency, free: total - used, used, total })) }) as Balances;

describe('holdings', () => {
  it('lists positive balances of every wallet read, with the account name or exchange', () => {
    const reads: WalletRead[] = [
      { account: acc('a1'), wallet: 'spot', balances: bal([['BTC', 0.2], ['USDT', 100, 40], ['ETH', 0]]) },
      { account: acc('a1'), wallet: 'derivatives', balances: bal([['USDT', 50]]) },
      { account: acc('a2', null, 'bybit'), wallet: 'spot', balances: bal([['BTC', 0.1]]) },
    ];
    expect(holdingsOf(reads).map((h) => [h.key, h.label, h.total, h.used])).toEqual([
      ['a1:spot:BTC', 'Main', 0.2, 0],
      ['a1:spot:USDT', 'Main', 100, 40],
      ['a1:derivatives:USDT', 'Main', 50, 0],
      ['a2:spot:BTC', 'bybit', 0.1, 0],
    ]);
  });

  it('counts a unified account once when both reads return the same wallet', () => {
    const same = bal([['USDT', 100], ['BTC', 1]]);
    expect(sameWallet(same, bal([['BTC', 1], ['USDT', 100]]))).toBe(true);
    expect(sameWallet(same, bal([['USDT', 100]]))).toBe(false);
    // Equal totals with other amounts in use are two wallets.
    expect(sameWallet(same, bal([['BTC', 1], ['USDT', 100, 30]]))).toBe(false);
    const reads: WalletRead[] = [
      { account: acc('a1'), wallet: 'spot', balances: same },
      { account: acc('a1'), wallet: 'derivatives', balances: bal([['BTC', 1], ['USDT', 100]]) },
    ];
    expect(holdingsOf(reads).map((h) => h.key)).toEqual(['a1:spot:USDT', 'a1:spot:BTC']);
  });

  it('takes only a refusal for a missing wallet, not a timeout or an internal error', () => {
    expect(walletAbsent(new ApiError('NOT_SUPPORTED', 'no funding wallet', 400, false))).toBe(true);
    expect(walletAbsent(new ApiError('EXCHANGE_ACCESS_DENIED', 'futures not enabled', 403, false))).toBe(true);
    expect(walletAbsent(new ApiError('TIMEOUT', 'slow', 504, true))).toBe(false);
    expect(walletAbsent(new ApiError('INTERNAL', 'bad JSON', 500, false))).toBe(false);
    expect(walletAbsent(new Error('no futures'))).toBe(false);
  });

  it('skips a funding read that repeats the spot or the derivatives wallet, keeps a funding wallet of its own', () => {
    const spot = bal([['BTC', 1]]);
    const futures = bal([['USDT', 50]]);
    const repeat: WalletRead[] = [
      { account: acc('a1'), wallet: 'funding', balances: bal([['USDT', 50]]) },
      { account: acc('a1'), wallet: 'spot', balances: spot },
      { account: acc('a1'), wallet: 'derivatives', balances: futures },
      { account: acc('a2'), wallet: 'spot', balances: spot },
      { account: acc('a2'), wallet: 'funding', balances: bal([['BTC', 1]]) },
    ];
    expect(holdingsOf(repeat).map((h) => h.key)).toEqual(['a1:spot:BTC', 'a1:derivatives:USDT', 'a2:spot:BTC']);
    const own: WalletRead[] = [
      { account: acc('a1'), wallet: 'spot', balances: spot },
      { account: acc('a1'), wallet: 'funding', balances: bal([['USDC', 25]]) },
    ];
    expect(holdingsOf(own).map((h) => h.key)).toEqual(['a1:spot:BTC', 'a1:funding:USDC']);
  });

  it('values assets, largest first, with shares by value and by amount when unpriced', () => {
    const reads: WalletRead[] = [
      { account: acc('a1'), wallet: 'spot', balances: bal([['BTC', 0.2], ['USDT', 100], ['XYZ', 5]]) },
      { account: acc('a1'), wallet: 'derivatives', balances: bal([['USDT', 300], ['XYZ', 15]]) },
    ];
    const price: Record<string, number | undefined> = { BTC: 1000, USDT: 1 };
    const { rows, total } = assetRows(holdingsOf(reads), (h) => (price[h.currency] === undefined ? { loading: false } : { value: h.total * price[h.currency]!, loading: false }));
    expect(total).toEqual({ total: 600, loading: false, stale: false, unpriced: 2, failed: 0 });
    expect(rows.map((r) => [r.currency, r.total, r.usdValue, r.pct.toFixed(1), r.color])).toEqual([
      ['USDT', 400, 400, '66.7', '#10B981'],
      ['BTC', 0.2, 200, '33.3', '#3B82F6'],
      ['XYZ', 20, 0, '0.0', '#F59E0B'],
    ]);
    expect(rows[0]!.sources.map((s) => [s.wallet, s.share])).toEqual([
      ['derivatives', 75],
      ['spot', 25],
    ]);
    // No price: the share is by amount.
    expect(rows[2]!.sources.map((s) => [s.wallet, s.share])).toEqual([
      ['derivatives', 75],
      ['spot', 25],
    ]);
    expect(rows[2]!.unpriced).toBe(true);
  });

  it('waits for loading prices and flags stale ones', () => {
    const reads: WalletRead[] = [{ account: acc('a1'), wallet: 'spot', balances: bal([['BTC', 1], ['ETH', 2]]) }];
    const { rows, total } = assetRows(holdingsOf(reads), (h) => (h.currency === 'BTC' ? { loading: true } : { value: 10, stale: true, loading: false }));
    expect(total).toMatchObject({ total: 10, loading: true, stale: true });
    expect(rows.find((r) => r.currency === 'BTC')!.loading).toBe(true);
  });
});
