import { describe, expect, it } from 'vitest';
import type { ExchangeAccount, LedgerEntry } from '@profitmaker/types/contract';
import type { LedgerRow } from './ledger';
import { dayLabel, fmtQty, groupByDay, matches, signedAmount, typeMeta } from './model';

const us = (iso: string) => Date.parse(iso) * 1000;
const A: ExchangeAccount = { id: 'acc-1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const entry = (o: Partial<LedgerEntry>): LedgerEntry => ({
  id: 'e1', type: 'trade', direction: 'out', currency: 'USDT', amount: 12.5, balance_after: null, fee: null, status: 'ok',
  reference_id: null, wallet: 'spot', ts_us: us('2026-12-20T10:00:00Z') as never, ts_precision: 'ms', ...o,
});
const row = (e: LedgerEntry): LedgerRow => ({ key: e.id, entry: e, account: A, label: 'Paper Binance', wallet: 'spot' });

describe('transaction history model', () => {
  it('labels the ccxt ledger types as the React widget does', () => {
    expect(typeMeta('deposit').label).toBe('Deposit');
    expect(typeMeta('WITHDRAW').label).toBe('Withdrawal');
    expect(typeMeta('commission').label).toBe('Fee');
    expect(typeMeta('cashback').label).toBe('Rebate');
    expect(typeMeta('funding').label).toBe('Funding');
    expect(typeMeta('').label).toBe('Transaction');
  });

  it('prints amounts with the digits they carry, signed by direction', () => {
    expect([0, 12.5, 0.000125, 0.123456789, 1234.5678, 3].map(fmtQty)).toEqual(['0', '12.5', '0.000125', '0.123457', '1,234.57', '3']);
    expect(signedAmount(entry({}))).toBe('-12.5 USDT');
    expect(signedAmount(entry({ direction: 'in', amount: 0.2, currency: 'BTC' }))).toBe('+0.2 BTC');
    expect(signedAmount(entry({ direction: null }))).toBe('12.5 USDT');
  });

  it('groups by day in the terminal time zone: Today, Yesterday, then the date', () => {
    const now = us('2026-12-20T12:00:00Z');
    expect(dayLabel(us('2026-12-20T01:00:00Z'), now, 'utc')).toBe('Today');
    expect(dayLabel(us('2026-12-19T23:00:00Z'), now, 'utc')).toBe('Yesterday');
    expect(dayLabel(us('2026-12-19T23:00:00Z'), now, 'utc+3')).toBe('Today');
    expect(dayLabel(us('2026-12-18T09:00:00Z'), now, 'utc')).toBe('Dec 18, 2026');
    const rows = [
      row(entry({ id: 'a', ts_us: us('2026-12-20T09:00:00Z') as never })),
      row(entry({ id: 'b', ts_us: us('2026-12-20T08:00:00Z') as never })),
      row(entry({ id: 'c', ts_us: us('2026-12-18T08:00:00Z') as never })),
    ];
    expect(groupByDay(rows, now, 'utc').map((g) => [g.day, g.rows.map((r) => r.key)])).toEqual([
      ['Today', ['a', 'b']],
      ['Dec 18, 2026', ['c']],
    ]);
  });

  it('finds a movement by type, currency, account, wallet, status or the order behind it', () => {
    const r = row(entry({ reference_id: 'ord-77', status: 'pending' }));
    for (const q of ['trade', 'usdt', 'paper', 'binance', 'spot', 'pending', 'ord-77', '  ']) expect(matches(r, q)).toBe(true);
    expect(matches(r, 'deposit')).toBe(false);
  });
});
