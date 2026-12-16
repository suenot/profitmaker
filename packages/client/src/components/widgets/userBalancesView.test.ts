import { describe, expect, it } from 'vitest';
import { ALL_ACCOUNTS, groupBalancesByAccount, pickAccounts } from './userBalancesView';

const accounts = [{ id: 'a' }, { id: 'b' }];

describe('pickAccounts (#46)', () => {
  it('returns all accounts, the picked one, or all again when the pick is gone', () => {
    expect(pickAccounts(accounts, ALL_ACCOUNTS)).toBe(accounts);
    expect(pickAccounts(accounts, 'b')).toEqual([{ id: 'b' }]);
    expect(pickAccounts(accounts, 'removed')).toBe(accounts);
  });
});

describe('groupBalancesByAccount (#46)', () => {
  const row = (accountId: string, currency: string, usdValue?: number) => ({
    accountId,
    exchange: accountId === 'a' ? 'binance' : 'bybit',
    email: accountId.toUpperCase(),
    currency,
    usdValue,
  });

  it('puts the larger account first and keeps the incoming row order inside each section', () => {
    const items = groupBalancesByAccount([row('a', 'BTC', 10), row('b', 'ETH', 50), row('a', 'XYZ'), row('a', 'USDT', 5)]);
    expect(items.map((i) => (i.kind === 'header' ? `# ${i.accountId}` : i.row.currency))).toEqual([
      '# b',
      'ETH',
      '# a',
      'BTC',
      'XYZ',
      'USDT',
    ]);
    expect(items[2]).toMatchObject({ kind: 'header', exchange: 'binance', label: 'A', usdTotal: 15, rows: 3, unpriced: 1 });
  });

  it('returns nothing for no rows', () => {
    expect(groupBalancesByAccount([])).toEqual([]);
  });
});
