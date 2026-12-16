/**
 * Pure view helpers for the User Balances widget (#46): which accounts it shows
 * and how its table splits into per-account sections.
 */

export const ALL_ACCOUNTS = 'all';

/** All accounts, or the one picked in the settings; a picked account that is gone falls back to all. */
export function pickAccounts<A extends { id?: string }>(accounts: A[], selectedAccountId: string): A[] {
  if (selectedAccountId === ALL_ACCOUNTS) return accounts;
  const picked = accounts.find((account) => account.id === selectedAccountId);
  return picked ? [picked] : accounts;
}

export interface AccountSectionHeader {
  kind: 'header';
  accountId: string;
  exchange: string;
  label: string;
  /** Sum of the priced rows only. */
  usdTotal: number;
  rows: number;
  /** Rows without a USD price, left out of usdTotal. */
  unpriced: number;
}

export type BalanceListItem<R> = AccountSectionHeader | { kind: 'row'; row: R };

/**
 * One section per account, largest USD subtotal first. Inside a section rows
 * keep the order they came in, so the user's column sort still applies.
 */
export function groupBalancesByAccount<
  R extends { accountId: string; exchange: string; email: string; usdValue?: number },
>(rows: R[]): BalanceListItem<R>[] {
  const sections = new Map<string, { header: AccountSectionHeader; rows: R[] }>();
  for (const row of rows) {
    let section = sections.get(row.accountId);
    if (!section) {
      section = {
        header: {
          kind: 'header',
          accountId: row.accountId,
          exchange: row.exchange,
          label: row.email,
          usdTotal: 0,
          rows: 0,
          unpriced: 0,
        },
        rows: [],
      };
      sections.set(row.accountId, section);
    }
    section.rows.push(row);
    section.header.rows += 1;
    if (row.usdValue === undefined) section.header.unpriced += 1;
    else section.header.usdTotal += row.usdValue;
  }
  return [...sections.values()]
    .sort((a, b) => b.header.usdTotal - a.header.usdTotal)
    .flatMap((section) => [section.header, ...section.rows.map((row) => ({ kind: 'row' as const, row }))]);
}
