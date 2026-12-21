import type { Holding } from '../../portfolio/holdings';
import type { UsdValue } from '../../portfolio/prices';

/** One balance: a coin in one wallet of one account, valued in USD. */
export interface BalanceRow {
  h: Holding;
  usd: UsdValue;
  /** Share of the total USD value shown (%), 0 when unpriced. */
  share: number;
}

export interface BalanceTotal {
  usd: number;
  loading: boolean;
  stale: boolean;
  /** Balances with no USD price; they count as 0. */
  unpriced: number;
}

export const SORT_KEYS = ['currency', 'account', 'wallet', 'free', 'used', 'total', 'usd'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export interface Sort {
  key: SortKey;
  desc: boolean;
}

const usdOf = (r: BalanceRow) => r.usd.value ?? 0;

/** Valued rows of the holdings, with their total. */
export function balanceRows(holdings: readonly Holding[], value: (h: Holding) => UsdValue): { rows: BalanceRow[]; total: BalanceTotal } {
  const total: BalanceTotal = { usd: 0, loading: false, stale: false, unpriced: 0 };
  const valued = holdings.map((h) => {
    const usd = value(h);
    if (usd.loading) total.loading = true;
    else if (usd.value === undefined) total.unpriced += 1;
    else total.usd += usd.value;
    if (usd.stale) total.stale = true;
    return { h, usd };
  });
  return { rows: valued.map((r) => ({ ...r, share: total.usd > 0 && r.usd.value !== undefined ? (r.usd.value / total.usd) * 100 : 0 })), total };
}

/** Balances worth less than `minUsd` left out; one still being priced or with no price stays. */
export const withoutSmall = (rows: readonly BalanceRow[], minUsd: number): BalanceRow[] =>
  rows.filter((r) => r.usd.loading || r.usd.value === undefined || r.usd.value >= minUsd);

const keyOf: Record<SortKey, (r: BalanceRow) => string | number> = {
  currency: (r) => r.h.currency,
  account: (r) => `${r.h.label} ${r.h.exchange}`,
  wallet: (r) => r.h.wallet,
  free: (r) => r.h.free,
  used: (r) => r.h.used,
  total: (r) => r.h.total,
  usd: usdOf,
};

/** Sorted by a column; ties by USD value, largest first. */
export function sortRows(rows: readonly BalanceRow[], sort: Sort): BalanceRow[] {
  const k = keyOf[sort.key];
  return [...rows].sort((a, b) => {
    const x = k(a);
    const y = k(b);
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return (sort.desc ? -c : c) || usdOf(b) - usdOf(a);
  });
}

export interface AccountSection {
  accountId: string;
  label: string;
  exchange: string;
  usd: number;
  rows: BalanceRow[];
}

/** Rows in one section per account (in the order the accounts first appear), each with its USD subtotal. */
export function byAccount(rows: readonly BalanceRow[]): AccountSection[] {
  const out = new Map<string, AccountSection>();
  for (const r of rows) {
    const s = out.get(r.h.accountId) ?? { accountId: r.h.accountId, label: r.h.label, exchange: r.h.exchange, usd: 0, rows: [] };
    s.usd += r.usd.value ?? 0;
    s.rows.push(r);
    out.set(r.h.accountId, s);
  }
  return [...out.values()];
}
