import type { Balance, Balances, ExchangeAccount, Market } from '@profitmaker/types/contract';
import { ApiError } from '../server/http';
import type { UsdValue } from './prices';

/**
 * What the user holds, account by account. Each account is read in three
 * wallets through API v2: spot (`market: 'spot'`), derivatives
 * (`market: 'futures'`) and funding (`wallet: 'funding'`, contract 1.5.0).
 * A unified account answers several reads with the same wallet, and an
 * exchange that has no funding wallet may answer with the spot one: such a
 * repeat is counted once. (The React client read "trading" and "funding",
 * which both returned the spot wallet, and summed them.)
 */

export type WalletKind = 'spot' | 'derivatives' | 'funding';

export interface WalletSpec {
  kind: WalletKind;
  market: Market;
  /** The wallet named to the exchange; none reads the wallet of the market. */
  wallet?: string;
}

/** In this order: a later read equal to an earlier one of the same account is a repeat. */
export const WALLETS: readonly WalletSpec[] = [
  { kind: 'spot', market: 'spot' },
  { kind: 'derivatives', market: 'futures' },
  { kind: 'funding', market: 'spot', wallet: 'funding' },
];

/**
 * Error codes by which the exchange says it has no such wallet for the
 * account, or refuses to read it: ccxt NotSupported and BadRequest, a key
 * without access to that wallet, an account the server cannot find.
 */
const ABSENT_CODES: ReadonlySet<string> = new Set(['NOT_SUPPORTED', 'BAD_REQUEST', 'EXCHANGE_ACCESS_DENIED', 'FORBIDDEN', 'NOT_FOUND']);

/**
 * A failed wallet read that says the wallet is not there. Anything else (a
 * timeout, a rate limit, a lost connection, an internal error) leaves the
 * wallet possibly there, so its read stays due and blocks a snapshot.
 */
export function walletAbsent(err: unknown): boolean {
  return err instanceof ApiError && ABSENT_CODES.has(err.code);
}

/** The query of one wallet read. */
export const walletQuery = (w: WalletSpec) => ({ market: w.market, ...(w.wallet ? { wallet: w.wallet } : {}) });

export interface WalletRead {
  account: ExchangeAccount;
  wallet: WalletKind;
  balances: Balances;
}

/** One coin in one wallet of one account. */
export interface Holding {
  key: string;
  accountId: string;
  /** The account's name, else its exchange. */
  label: string;
  exchange: string;
  wallet: WalletKind;
  currency: string;
  total: number;
  free: number;
  used: number;
}

const totalOf = (b: Balance): number => b.total ?? (b.free ?? 0) + (b.used ?? 0);

/**
 * Two reads of the same wallet: the same coins with the same total, free and
 * used amounts. API v2 does not say which wallet answered, so two wallets that
 * hold exactly the same are taken for one (a unified account); the server
 * naming the wallet will settle it.
 */
export function sameWallet(a: Balances, b: Balances): boolean {
  const list = (x: Balances) =>
    x.balances
      .filter((r) => totalOf(r) > 0)
      .map((r) => `${r.currency}:${totalOf(r)}:${r.free ?? ''}:${r.used ?? ''}`)
      .sort()
      .join('|');
  return list(a) === list(b);
}

const ORDER: Record<WalletKind, number> = { spot: 0, derivatives: 1, funding: 2 };

export function holdingsOf(reads: readonly WalletRead[]): Holding[] {
  // A read equal to an earlier wallet of the same account (in WALLETS order) is a repeat.
  const repeats = new Set<WalletRead>();
  const kept = new Map<string, Balances[]>();
  for (const r of [...reads].sort((a, b) => ORDER[a.wallet] - ORDER[b.wallet])) {
    const earlier = kept.get(r.account.id) ?? [];
    if (earlier.some((b) => sameWallet(b, r.balances))) repeats.add(r);
    else kept.set(r.account.id, [...earlier, r.balances]);
  }
  const out: Holding[] = [];
  for (const r of reads) {
    if (repeats.has(r)) continue;
    for (const b of r.balances.balances) {
      const total = totalOf(b);
      if (!(total > 0)) continue;
      out.push({
        key: `${r.account.id}:${r.wallet}:${b.currency}`,
        accountId: r.account.id,
        label: r.account.label || r.account.exchange,
        exchange: r.account.exchange,
        wallet: r.wallet,
        currency: b.currency,
        total,
        free: b.free ?? 0,
        used: b.used ?? 0,
      });
    }
  }
  return out;
}

/** Categorical colors of the allocation, one per asset in order of value (the React palette). */
export const PIE_COLORS = ['#10B981', '#3B82F6', '#F59E0B', '#EF4444', '#8B5CF6', '#06B6D4', '#F97316', '#EC4899', '#84CC16', '#6366F1', '#14B8A6', '#F43F5E'];

export interface SourceRow extends Holding {
  usd: UsdValue;
  /** Share of the asset held here, by USD value when priced, else by amount (%). */
  share: number;
}

export interface AssetRow {
  currency: string;
  total: number;
  usdValue: number;
  stale: boolean;
  loading: boolean;
  /** Some holding of it has no USD price. */
  unpriced: boolean;
  /** Share of the portfolio's USD total (%). */
  pct: number;
  color: string;
  sources: SourceRow[];
}

export interface PortfolioTotal {
  total: number;
  /** A price is still being taken: the total is not final. */
  loading: boolean;
  /** Some value uses a price whose last update failed. */
  stale: boolean;
  /** Holdings with no USD price; they count as 0. */
  unpriced: number;
  /** Of those, the ones whose price could not be read (it may come later). */
  failed: number;
}

/** Holdings by asset, valued, largest first, with the portfolio total. */
export function assetRows(holdings: readonly Holding[], value: (h: Holding) => UsdValue): { rows: AssetRow[]; total: PortfolioTotal } {
  const total: PortfolioTotal = { total: 0, loading: false, stale: false, unpriced: 0, failed: 0 };
  const byAsset = new Map<string, { currency: string; total: number; usdValue: number; stale: boolean; loading: boolean; unpriced: boolean; sources: { h: Holding; usd: UsdValue }[] }>();
  for (const h of holdings) {
    const usd = value(h);
    const e = byAsset.get(h.currency) ?? { currency: h.currency, total: 0, usdValue: 0, stale: false, loading: false, unpriced: false, sources: [] };
    e.total += h.total;
    if (usd.loading) {
      e.loading = true;
      total.loading = true;
    } else if (usd.value === undefined || !Number.isFinite(usd.value)) {
      e.unpriced = true;
      total.unpriced += 1;
      if (usd.failed) total.failed += 1;
    } else {
      e.usdValue += usd.value;
      total.total += usd.value;
    }
    if (usd.stale) e.stale = total.stale = true;
    e.sources.push({ h, usd });
    byAsset.set(h.currency, e);
  }
  const rows = [...byAsset.values()]
    .sort((a, b) => b.usdValue - a.usdValue || a.currency.localeCompare(b.currency))
    .map((a, i): AssetRow => ({
      currency: a.currency,
      total: a.total,
      usdValue: a.usdValue,
      stale: a.stale,
      loading: a.loading,
      unpriced: a.unpriced,
      pct: total.total > 0 ? (a.usdValue / total.total) * 100 : 0,
      color: PIE_COLORS[i % PIE_COLORS.length]!,
      sources: a.sources
        .map(({ h, usd }) => ({
          ...h,
          usd,
          share: a.usdValue > 0 ? ((usd.value ?? 0) / a.usdValue) * 100 : a.total > 0 ? (h.total / a.total) * 100 : 0,
        }))
        .sort((x, y) => y.share - x.share || y.total - x.total),
    }));
  return { rows, total };
}
