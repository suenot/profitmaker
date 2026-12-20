import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Percent, Receipt, Wallet, type IconNode } from 'lucide';
import type { LedgerEntry } from '@profitmaker/types/contract';
import { formatDay } from '../../lib/time';
import type { LedgerRow } from './ledger';

export interface TypeMeta {
  label: string;
  icon: IconNode;
  /** Tailwind color of the icon (the React colors). */
  color: string;
}

/** Label and icon of a ccxt ledger type, as the React widget shows them. */
export function typeMeta(type: string): TypeMeta {
  switch ((type || '').toLowerCase()) {
    case 'deposit':
      return { label: 'Deposit', icon: ArrowDownLeft, color: 'text-green-400' };
    case 'withdrawal':
    case 'withdraw':
      return { label: 'Withdrawal', icon: ArrowUpRight, color: 'text-red-400' };
    case 'transfer':
      return { label: 'Transfer', icon: ArrowLeftRight, color: 'text-blue-400' };
    case 'trade':
      return { label: 'Trade', icon: Receipt, color: 'text-terminal-muted' };
    case 'fee':
    case 'commission':
      return { label: 'Fee', icon: Percent, color: 'text-orange-400' };
    case 'rebate':
    case 'cashback':
      return { label: 'Rebate', icon: ArrowDownLeft, color: 'text-green-400' };
    default:
      return { label: type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Transaction', icon: Wallet, color: 'text-terminal-muted' };
  }
}

/** An amount with the digits it carries: 12.5, 0.000125, 1,234.57 (no padding zeros). */
export function fmtQty(n: number): string {
  if (!n) return '0';
  const a = Math.abs(n);
  if (a < 1) return n.toLocaleString('en-US', { maximumSignificantDigits: 6 });
  return n.toLocaleString('en-US', { maximumFractionDigits: a >= 1000 ? 2 : 4 });
}

/** The signed amount of a movement: + credited, - debited, no sign when the exchange did not say. */
export function signedAmount(e: Pick<LedgerEntry, 'direction' | 'amount' | 'currency'>): string {
  const sign = e.direction === 'out' ? '-' : e.direction === 'in' ? '+' : '';
  return `${sign}${fmtQty(e.amount)} ${e.currency}`;
}

const DAY_US = 86_400_000_000;

/** Today, Yesterday or the day (Dec 20, 2026) of a movement in the terminal's time zone. */
export function dayLabel(tsUs: number, nowUs: number, tz: string): string {
  const day = formatDay(tsUs, tz);
  if (day === formatDay(nowUs, tz)) return 'Today';
  if (day === formatDay(nowUs - DAY_US, tz)) return 'Yesterday';
  return day;
}

/** Rows (newest first) grouped by day, in order. */
export function groupByDay(rows: readonly LedgerRow[], nowUs: number, tz: string): { day: string; rows: LedgerRow[] }[] {
  const out: { day: string; rows: LedgerRow[] }[] = [];
  for (const r of rows) {
    const day = dayLabel(r.entry.ts_us, nowUs, tz);
    const last = out.at(-1);
    if (last?.day === day) last.rows.push(r);
    else out.push({ day, rows: [r] });
  }
  return out;
}

/** The search of the widget: type, currency, account, exchange, wallet, status or the id of the order behind it. */
export function matches(r: LedgerRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const e = r.entry;
  return [typeMeta(e.type).label, e.type, e.currency, r.label, r.account.exchange, r.wallet, e.status ?? '', e.reference_id ?? ''].some((s) =>
    s.toLowerCase().includes(q),
  );
}
