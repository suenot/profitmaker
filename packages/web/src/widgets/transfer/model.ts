import type { TransferBalances, TransferWallet } from '@profitmaker/types/contract';

/** Stablecoins first: they are what people move to margin a futures wallet (the React order). */
const STABLES = ['USDT', 'USDC', 'FDUSD', 'USD', 'DAI', 'TUSD', 'USDE', 'EUR'];
const rank = (code: string) => {
  const i = STABLES.indexOf(code.toUpperCase());
  return i === -1 ? STABLES.length : i;
};

/** Assets the source wallet holds, stablecoins first, then by name. */
export function assetOptions(balances: TransferBalances['balances'] | null | undefined): { currency: string; free: number }[] {
  return (balances ?? []).filter((b) => b.free > 0).sort((a, b) => rank(a.currency) - rank(b.currency) || a.currency.localeCompare(b.currency));
}

/** Why the amount cannot be sent, or null when it can. */
export function amountProblem(amount: number | null, available: number): string | null {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) return 'Enter an amount';
  if (amount > available) return 'More than available';
  return null;
}

/** New source and target after a pick on one side; picking the wallet of the other side swaps them. */
export function pickWallet(side: 'from' | 'to', picked: string, current: { from: string; to: string }): { from: string; to: string } {
  if (side === 'from') return picked === current.to ? { from: picked, to: current.from } : { ...current, from: picked };
  return picked === current.from ? { from: current.to, to: picked } : { ...current, to: picked };
}

/** The first two wallets as the starting pair. */
export function defaultPair(wallets: readonly TransferWallet[]): { from: string; to: string } {
  return { from: wallets[0]?.id ?? '', to: wallets[1]?.id ?? '' };
}

/** A typed amount: digits with one dot or comma, else null. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^\d*\.?\d*$/.test(t) || t === '' || t === '.') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
