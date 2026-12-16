import type { TransferAccount, TransferBalances } from '@profitmaker/types';

/**
 * Pure helpers of the Transfer widget (#49): which assets can be moved, whether
 * an amount fits, how wallets pair up. Kept apart from the component so they
 * are tested without a DOM.
 */

/** Stablecoins first: they are what people move to margin a futures wallet. */
const STABLES = ['USDT', 'USDC', 'FDUSD', 'USD', 'DAI', 'TUSD', 'USDE', 'EUR'];

const rank = (code: string): number => {
  const i = STABLES.indexOf(code.toUpperCase());
  return i === -1 ? STABLES.length : i;
};

export interface AssetOption {
  code: string;
  free: number;
}

/** Assets the source wallet holds, stablecoins first, then by name. */
export function assetOptions(balances: TransferBalances | null | undefined): AssetOption[] {
  return Object.entries(balances ?? {})
    .filter(([, free]) => Number.isFinite(free) && free > 0)
    .map(([code, free]) => ({ code, free }))
    .sort((a, b) => rank(a.code) - rank(b.code) || a.code.localeCompare(b.code));
}

/** Why the amount cannot be sent, or null when it can. */
export function amountProblem(amount: number | undefined, available: number): string | null {
  if (amount === undefined || !Number.isFinite(amount) || amount <= 0) return 'Enter an amount';
  if (amount > available) return 'More than available';
  return null;
}

/**
 * New source and target after the user picks `picked` on one side. Picking the
 * wallet already on the other side swaps them, so the two never match.
 */
export function pickWallet(
  side: 'from' | 'to',
  picked: string,
  current: { from: string; to: string },
): { from: string; to: string } {
  if (side === 'from') return picked === current.to ? { from: picked, to: current.from } : { ...current, from: picked };
  return picked === current.from ? { from: current.to, to: picked } : { ...current, to: picked };
}

/** First two wallets as the starting pair. */
export function defaultPair(accounts: TransferAccount[]): { from: string; to: string } {
  return { from: accounts[0]?.id ?? '', to: accounts[1]?.id ?? '' };
}

/** Up to 8 decimals with thousands separators, never in exponent form. */
export function formatAmount(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '0';
  return value.toLocaleString('en-US', { maximumFractionDigits: 8 });
}
