import { describe, expect, it } from 'vitest';
import type { ExchangeAccount, Group } from '@profitmaker/types/contract';
import { accountName, buildInstruments, exchangesToLoad, groupInstrument, instrumentKey, instrumentPatch, PUBLIC_ACCOUNT, searchInstruments, MAX_ROWS } from './instruments';

const T = 1 as never;
const paper: ExchangeAccount = { id: 'acc-1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const group = (over: Partial<Group> = {}): Group => ({
  id: 'g', name: 'Red', color: '#F44336', trading_pair: null, account: null, exchange: null, market: null, description: null, created_ts_us: T, updated_ts_us: T, ...over,
});

describe('exchangesToLoad', () => {
  const exchanges = ['binance', 'bybit', 'okx'];
  it('loads the account exchanges and the group exchange', () => {
    expect(exchangesToLoad({ accounts: [paper], exchanges, groupExchange: 'okx', query: '' })).toEqual(['binance', 'okx']);
  });
  it('falls back to Binance without accounts', () => {
    expect(exchangesToLoad({ accounts: [], exchanges, groupExchange: null, query: '' })).toEqual(['binance']);
  });
  it('adds public exchanges a query word names', () => {
    expect(exchangesToLoad({ accounts: [paper], exchanges, groupExchange: null, query: 'bybit btc' })).toEqual(['binance', 'bybit']);
    expect(exchangesToLoad({ accounts: [paper], exchanges, groupExchange: null, query: 'b' })).toEqual(['binance']);
  });
});

describe('buildInstruments and searchInstruments', () => {
  const catalogs = { binance: { spot: ['BTC/USDT', 'ETH/USDT'], futures: ['BTC/USDT:USDT'] }, bybit: { spot: ['BTC/USDT'] } };
  const all = buildInstruments([paper], catalogs);

  it('lists account exchanges under the account and other exchanges as public data', () => {
    expect(all.map(instrumentKey)).toEqual([
      'acc-1|binance|spot|BTC/USDT',
      'acc-1|binance|spot|ETH/USDT',
      'acc-1|binance|futures|BTC/USDT:USDT',
      `${PUBLIC_ACCOUNT}|bybit|spot|BTC/USDT`,
    ]);
  });

  it('matches every word against the account name, exchange, market or pair', () => {
    expect(searchInstruments(all, 'paper spot btc/usdt', null).rows.map(instrumentKey)).toEqual(['acc-1|binance|spot|BTC/USDT']);
    expect(searchInstruments(all, 'usdt', null).total).toBe(4);
  });

  it('carries sandbox on sandbox accounts only and matches sandbox queries (#505)', () => {
    const sandboxAccount: ExchangeAccount = { ...paper, id: 'acc-sb', label: 'Desk', sandbox: true };
    const both = buildInstruments([paper, sandboxAccount], catalogs);
    expect(both.find((i) => i.account === 'acc-1')?.sandbox).toBeUndefined();
    expect(both.find((i) => i.account === 'acc-sb')?.sandbox).toBe(true);
    expect(searchInstruments(both, 'sandbox spot btc', null).rows.map(instrumentKey)).toEqual(['acc-sb|binance|spot|BTC/USDT']);
  });

  it('puts the current selection first and caps the rows', () => {
    const current = all[2]!;
    expect(searchInstruments(all, '', current).rows[0]).toEqual(current);
    const many = Array.from({ length: 300 }, (_, i) => ({ ...all[0]!, pair: `P${i}/USDT` }));
    const r = searchInstruments(many, 'usdt', null);
    expect(r.rows).toHaveLength(MAX_ROWS);
    expect(r.total).toBe(300);
  });
});

describe('group instrument', () => {
  it('reads the group, naming its account', () => {
    expect(groupInstrument(group({ account: 'acc-1', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }), [paper])).toEqual({
      account: 'acc-1', accountLabel: 'Paper Binance', exchange: 'binance', market: 'spot', pair: 'BTC/USDT',
    });
    expect(groupInstrument(group({ exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }), [])?.account).toBe(PUBLIC_ACCOUNT);
    expect(groupInstrument(group({ exchange: 'binance' }), [])).toBeNull();
  });

  it('never stores the public marker as an account; a cleared choice empties the group', () => {
    expect(instrumentPatch({ account: PUBLIC_ACCOUNT, accountLabel: '-', exchange: 'bybit', market: 'spot', pair: 'BTC/USDT' })).toEqual({ account: null, exchange: 'bybit', market: 'spot', trading_pair: 'BTC/USDT' });
    expect(instrumentPatch(null)).toEqual({ account: null, exchange: null, market: null, trading_pair: null });
  });

  it('names an account in the group menu, the id only when no account matches (parity fix 2)', () => {
    expect(accountName('acc-1', [paper])).toBe('Paper Binance');
    expect(accountName('acc-x', [paper])).toBe('acc-x');
  });
});
