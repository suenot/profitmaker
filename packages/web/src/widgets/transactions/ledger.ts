import { createMemo } from 'solid-js';
import type { ExchangeAccount, LedgerEntry } from '@profitmaker/types/contract';
import { createAccountReads, type AccountRow, type ReadFailure } from '../../account/reads';
import { WALLETS, walletQuery } from '../../portfolio/holdings';
import type { Bus } from '../../sync/bus';

/** Movements asked for per wallet (the React widget asked for 100 per account). */
export const LEDGER_LIMIT = 100;

/** One balance movement, with the account and wallet it was read from. */
export interface LedgerRow extends Omit<AccountRow<LedgerEntry>, 'item'> {
  entry: LedgerEntry;
}

export type LedgerFailure = ReadFailure;

export interface LedgerDeps {
  bus: Pick<Bus, 'query'>;
  /** The identity the accounts belong to (the portfolio's owner). */
  owner: () => string | null;
  accounts: () => readonly ExchangeAccount[];
  now?: () => number;
}

/**
 * The balance movements of the user's exchange accounts through
 * `account.ledger` (contract 1.5.0): each account in its spot, derivatives
 * and funding wallets, like the portfolio (`account/reads.ts`).
 */
export function createLedger(deps: LedgerDeps) {
  const reads = createAccountReads<LedgerEntry>({
    owner: deps.owner,
    accounts: deps.accounts,
    scopes: WALLETS,
    ...(deps.now ? { now: deps.now } : {}),
    read: async (account, scope) =>
      (await deps.bus.query('account.ledger', { account_id: account.id, exchange: account.exchange, ...walletQuery(scope), limit: LEDGER_LIMIT })).entries,
    idOf: (e) => JSON.stringify([e.id, e.currency]),
  });
  /** Every movement, newest first. */
  const rows = createMemo((): LedgerRow[] =>
    reads
      .rows()
      .map(({ item, ...r }) => ({ ...r, entry: item }))
      .sort((a, b) => b.entry.ts_us - a.entry.ts_us),
  );
  /** Some wallet answered the full count, so older movements may exist that are not shown. */
  const truncated = () => reads.full(LEDGER_LIMIT);
  return { rows, loading: reads.loading, failures: reads.failures, failed: reads.failed, truncated, refresh: reads.refresh };
}

export type Ledger = ReturnType<typeof createLedger>;
