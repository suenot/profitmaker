import { createMemo, createStore } from 'solid-js';
import type { ExchangeAccount, LedgerEntry } from '@profitmaker/types/contract';
import { WALLETS, walletQuery, type WalletKind, type WalletSpec } from '../../portfolio/holdings';
import type { Bus } from '../../sync/bus';

/** Movements asked for per wallet (the React widget asked for 100 per account). */
export const LEDGER_LIMIT = 100;

interface Read {
  entries: LedgerEntry[] | null;
  error: string | null;
  /** When the last read was started, successful or not (Date.now()). */
  triedAt: number | null;
  loading: boolean;
}

/** One balance movement, with the account and wallet it was read from. */
export interface LedgerRow {
  key: string;
  entry: LedgerEntry;
  account: ExchangeAccount;
  /** The account's name, else its exchange. */
  label: string;
  wallet: WalletKind;
}

export interface LedgerFailure {
  account: ExchangeAccount;
  wallet: WalletKind;
  error: string;
  /** Movements from an earlier read are still shown. */
  cached: boolean;
}

export interface LedgerDeps {
  bus: Pick<Bus, 'query'>;
  /** The identity the accounts belong to (the portfolio's owner). */
  owner: () => string | null;
  accounts: () => readonly ExchangeAccount[];
  now?: () => number;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The balance movements of the user's exchange accounts through
 * `account.ledger` (contract 1.5.0): each account in its spot, derivatives
 * and funding wallets, like the portfolio. Reads are kept under the identity
 * they were made for, so a switch never shows another user's movements. A
 * movement read from two wallets (a unified account, an exchange without a
 * separate funding ledger) is listed once.
 */
export function createLedger(deps: LedgerDeps) {
  const now = deps.now ?? Date.now;
  const [reads, setReads] = createStore<Record<string, Read>>({});
  const inFlight = new Map<string, Promise<void>>();
  const keyOf = (who: string, accountId: string, wallet: WalletKind) => JSON.stringify([who, accountId, wallet]);
  const entry = (accountId: string, wallet: WalletKind): Read | undefined => {
    const who = deps.owner();
    return who ? reads[keyOf(who, accountId, wallet)] : undefined;
  };

  function readOne(who: string, account: ExchangeAccount, wallet: WalletSpec): Promise<void> {
    const key = keyOf(who, account.id, wallet.kind);
    const running = inFlight.get(key);
    if (running) return running;
    const startedAt = now();
    setReads((s) => {
      const prev = s[key];
      s[key] = { entries: prev?.entries ?? null, error: prev?.error ?? null, triedAt: startedAt, loading: true };
    });
    const job = deps.bus
      .query('account.ledger', { account_id: account.id, exchange: account.exchange, ...walletQuery(wallet), limit: LEDGER_LIMIT })
      .then(
        (ledger) => setReads((s) => void (s[key] = { entries: ledger.entries, error: null, triedAt: startedAt, loading: false })),
        (err: unknown) =>
          setReads((s) => {
            const prev = s[key];
            s[key] = { entries: prev?.entries ?? null, error: message(err), triedAt: startedAt, loading: false };
          }),
      )
      .finally(() => inFlight.delete(key));
    inFlight.set(key, job);
    return job;
  }

  /** Reads every wallet not read (or tried) within maxAgeMs, all at once; 0 reads them all again. */
  async function refresh(maxAgeMs = 0): Promise<void> {
    const who = deps.owner();
    if (!who) return;
    const t = now();
    const jobs: Promise<void>[] = [];
    for (const account of deps.accounts()) {
      for (const wallet of WALLETS) {
        const e = reads[keyOf(who, account.id, wallet.kind)];
        if (e?.triedAt != null && t - e.triedAt < maxAgeMs) continue;
        jobs.push(readOne(who, account, wallet));
      }
    }
    await Promise.all(jobs);
  }

  /** Every movement, newest first. */
  const rows = createMemo((): LedgerRow[] => {
    const seen = new Set<string>();
    const out: LedgerRow[] = [];
    for (const account of deps.accounts()) {
      for (const w of WALLETS) {
        for (const e of entry(account.id, w.kind)?.entries ?? []) {
          const key = JSON.stringify([account.id, e.id, e.currency]);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ key, entry: e, account, label: account.label || account.exchange, wallet: w.kind });
        }
      }
    }
    return out.sort((a, b) => b.entry.ts_us - a.entry.ts_us);
  });
  const loading = createMemo(() => deps.accounts().some((a) => WALLETS.some((w) => entry(a.id, w.kind)?.loading)));
  /** Failed reads: spot always, the others only after a success (an exchange without such a wallet fails that read every time). */
  const failures = createMemo((): LedgerFailure[] =>
    deps.accounts().flatMap((account) =>
      WALLETS.flatMap((w) => {
        const e = entry(account.id, w.kind);
        if (!e?.error || (w.kind !== 'spot' && e.entries === null)) return [];
        return [{ account, wallet: w.kind, error: e.error, cached: e.entries !== null }];
      }),
    ),
  );
  /** Some wallet answered the full count, so older movements may exist that are not shown. */
  const truncated = createMemo(() => deps.accounts().some((a) => WALLETS.some((w) => (entry(a.id, w.kind)?.entries?.length ?? 0) >= LEDGER_LIMIT)));
  /** Every spot read failed and none ever succeeded: nothing can be shown. */
  const failed = createMemo(() => {
    const list = deps.accounts();
    return list.length > 0 && list.every((a) => {
      const e = entry(a.id, 'spot');
      return !!e?.error && e.entries === null && !e.loading;
    });
  });

  return { rows, loading, failures, failed, truncated, refresh };
}

export type Ledger = ReturnType<typeof createLedger>;
