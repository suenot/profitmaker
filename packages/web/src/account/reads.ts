import { createMemo, createStore } from 'solid-js';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import { walletAbsent, type WalletKind, type WalletSpec } from '../portfolio/holdings';

/**
 * Reads of one kind (orders, fills, positions, ledger movements) across the
 * user's exchange accounts, each in a set of wallets, on demand: on open and
 * on a refresh button, never on a poll. Reads are kept under the identity and
 * the query they were made for, so a switch of user or of filter never shows
 * the old answer as the new one. An item read from two wallets (a unified
 * account) is listed once, from the first wallet in `scopes` order.
 */

interface Read<T> {
  items: readonly T[] | null;
  error: string | null;
  /** When the last read was started, successful or not (Date.now()). */
  triedAt: number | null;
  loading: boolean;
  /** The last read failed for good: the exchange has no such wallet for the account (`walletAbsent`). */
  absent: boolean;
}

/** One item with the account and wallet it was read from. */
export interface AccountRow<T> {
  key: string;
  item: T;
  account: ExchangeAccount;
  /** The account's name, else its exchange. */
  label: string;
  wallet: WalletKind;
}

export interface ReadFailure {
  account: ExchangeAccount;
  wallet: WalletKind;
  error: string;
  /** Items from an earlier read are still shown. */
  cached: boolean;
}

export interface AccountReadsDeps<T> {
  /** The identity the accounts belong to (the portfolio's owner). */
  owner: () => string | null;
  accounts: () => readonly ExchangeAccount[];
  scopes: readonly WalletSpec[];
  /** The filter the reads answer; a change starts new reads. */
  query?: () => string;
  read: (account: ExchangeAccount, scope: WalletSpec) => Promise<readonly T[]>;
  /** Identity of an item within its account. */
  idOf: (item: T) => string;
  now?: () => number;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createAccountReads<T>(deps: AccountReadsDeps<T>) {
  const now = deps.now ?? Date.now;
  const query = deps.query ?? (() => '');
  const [reads, setReads] = createStore<Record<string, Read<T>>>({});
  const inFlight = new Map<string, Promise<void>>();
  const keyOf = (who: string, q: string, accountId: string, wallet: WalletKind) => JSON.stringify([who, q, accountId, wallet]);
  const entry = (accountId: string, wallet: WalletKind): Read<T> | undefined => {
    const who = deps.owner();
    return who ? reads[keyOf(who, query(), accountId, wallet)] : undefined;
  };

  function readOne(account: ExchangeAccount, scope: WalletSpec, fresh = false): Promise<void> {
    const who = deps.owner();
    if (!who) return Promise.resolve();
    const key = keyOf(who, query(), account.id, scope.kind);
    const running = inFlight.get(key);
    // A fresh read (after an own change) starts once the read in flight is in, so its answer is newer than the change.
    if (running) return fresh ? running.then(() => readOne(account, scope)) : running;
    const startedAt = now();
    setReads((s) => {
      const prev = s[key];
      s[key] = { items: prev?.items ?? null, error: prev?.error ?? null, triedAt: startedAt, loading: true, absent: prev?.absent ?? false };
    });
    const job = deps
      .read(account, scope)
      .then(
        (items) => setReads((s) => void (s[key] = { items, error: null, triedAt: startedAt, loading: false, absent: false })),
        (err: unknown) =>
          setReads((s) => {
            const prev = s[key];
            s[key] = { items: prev?.items ?? null, error: message(err), triedAt: startedAt, loading: false, absent: walletAbsent(err) };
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
      for (const scope of deps.scopes) {
        const e = reads[keyOf(who, query(), account.id, scope.kind)];
        if (e?.triedAt != null && t - e.triedAt < maxAgeMs) continue;
        jobs.push(readOne(account, scope, maxAgeMs === 0));
      }
    }
    await Promise.all(jobs);
  }

  /** Reads one account again in every wallet (after an own order or cancel). */
  async function refreshAccount(accountId: string): Promise<void> {
    const account = deps.accounts().find((a) => a.id === accountId);
    if (account) await Promise.all(deps.scopes.map((s) => readOne(account, s, true)));
  }

  /** Every item, in account and wallet order (callers sort). */
  const rows = createMemo((): AccountRow<T>[] => {
    const seen = new Set<string>();
    const out: AccountRow<T>[] = [];
    for (const account of deps.accounts()) {
      for (const scope of deps.scopes) {
        for (const item of entry(account.id, scope.kind)?.items ?? []) {
          const key = JSON.stringify([account.id, deps.idOf(item)]);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ key, item, account, label: account.label || account.exchange, wallet: scope.kind });
        }
      }
    }
    return out;
  });
  const loading = createMemo(() => deps.accounts().some((a) => deps.scopes.some((s) => entry(a.id, s.kind)?.loading)));
  /** Failed reads: the first wallet always, the others unless the exchange has no such wallet (a lasting failure before any success). */
  const failures = createMemo((): ReadFailure[] =>
    deps.accounts().flatMap((account) =>
      deps.scopes.flatMap((s, i) => {
        const e = entry(account.id, s.kind);
        if (!e?.error || (i > 0 && e.items === null && e.absent)) return [];
        return [{ account, wallet: s.kind, error: e.error, cached: e.items !== null }];
      }),
    ),
  );
  /** Every read is in and none ever succeeded, in any wallet: nothing can be shown. */
  const failed = createMemo(() => {
    const list = deps.accounts();
    if (list.length === 0) return false;
    let error = false;
    for (const a of list) {
      for (const s of deps.scopes) {
        const e = entry(a.id, s.kind);
        if (!e || e.loading || e.items !== null) return false;
        if (e.error) error = true;
      }
    }
    return error;
  });
  /** Some wallet answered `limit` items or more, so older ones may exist that are not shown. */
  const full = (limit: number) => deps.accounts().some((a) => deps.scopes.some((s) => (entry(a.id, s.kind)?.items?.length ?? 0) >= limit));

  return { rows, loading, failures, failed, full, refresh, refreshAccount };
}

export type AccountReads<T> = ReturnType<typeof createAccountReads<T>>;
