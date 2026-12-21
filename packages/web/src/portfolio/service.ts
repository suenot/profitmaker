import { createEffect, createMemo, createSignal, createStore, onCleanup } from 'solid-js';
import type { Balances, ExchangeAccount } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import { WALLETS, assetRows, holdingsOf, walletAbsent, walletQuery, type WalletKind, type WalletRead } from './holdings';
import { USD_PRICE_TTL_MS, createUsdPrices, priceKey } from './prices';

interface ReadEntry {
  balances: Balances | null;
  error: string | null;
  /** When the last successful read came in (Date.now()). */
  readAt: number | null;
  /** When the last read was started, successful or not. */
  triedAt: number | null;
  loading: boolean;
  /** The last read failed for good: the exchange has no such wallet for the account (`walletAbsent`). */
  absent: boolean;
}

export interface PortfolioDeps {
  /** Read commands, and the user's exchange accounts with the identity they were loaded for. */
  bus: Pick<Bus, 'query' | 'accounts' | 'accountsOwner'>;
  /** The active identity ("sso:<session id>"); null when signed out. */
  owner: () => string | null;
  signedIn: () => boolean;
  now?: () => number;
}

/** A wallet whose last read failed. */
export interface ReadFailure {
  account: ExchangeAccount;
  wallet: WalletKind;
  error: string;
  /** Balances from an earlier read are still shown. */
  cached: boolean;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The user's portfolio across every exchange account, shared by the Balance
 * widget and the balance footer. It belongs to one identity: the accounts
 * show only once the bus loaded them for the active identity, and every read
 * is kept under its identity, so a switch never mixes two users. Balances are
 * read through API v2 on demand (`refresh`), never polled: an open Balance
 * widget reads on open and on its refresh button, the footer before its hourly
 * snapshot. Values come from `prices.ts`, re-priced every minute while the
 * page is visible.
 */
export function createPortfolio(deps: PortfolioDeps) {
  const now = deps.now ?? Date.now;
  const prices = createUsdPrices(
    {
      spotSymbols: async (exchange) => (await deps.bus.query('market.symbols', { exchange, market: 'spot' })).symbols,
      bid: async (exchange, symbol) => (await deps.bus.query('market.ticker', { exchange, market: 'spot', symbol })).bid,
    },
    { now },
  );
  /** The identity the shown data belongs to: the active one, once its accounts are loaded. */
  const owner = createMemo(() => {
    const o = deps.owner();
    return o !== null && deps.bus.accountsOwner() === o ? o : null;
  });
  const accounts = createMemo((): readonly ExchangeAccount[] => (owner() ? deps.bus.accounts() : []));
  const [reads, setReads] = createStore<Record<string, ReadEntry>>({});
  const inFlight = new Map<string, Promise<void>>();
  const keyOf = (who: string, accountId: string, wallet: WalletKind) => JSON.stringify([who, accountId, wallet]);
  const entry = (accountId: string, wallet: WalletKind): ReadEntry | undefined => {
    const who = owner();
    return who ? reads[keyOf(who, accountId, wallet)] : undefined;
  };

  function readOne(who: string, account: ExchangeAccount, wallet: (typeof WALLETS)[number], fresh = false): Promise<void> {
    const key = keyOf(who, account.id, wallet.kind);
    const running = inFlight.get(key);
    // A fresh read (after an own transfer or order) starts once the read in flight is in, so its answer is newer than the change.
    if (running) return fresh ? running.then(() => readOne(who, account, wallet)) : running;
    const startedAt = now();
    setReads((s) => {
      const prev = s[key];
      s[key] = { balances: prev?.balances ?? null, error: prev?.error ?? null, readAt: prev?.readAt ?? null, triedAt: startedAt, loading: true, absent: prev?.absent ?? false };
    });
    const job = deps.bus
      .query('account.balances', { account_id: account.id, exchange: account.exchange, ...walletQuery(wallet) })
      .then(
        (balances) => setReads((s) => void (s[key] = { balances, error: null, readAt: now(), triedAt: startedAt, loading: false, absent: false })),
        (err: unknown) =>
          setReads((s) => {
            const prev = s[key];
            // A failed read keeps the last good one (shown, with the error); an exchange with no derivatives or funding wallet fails that read every time.
            s[key] = { balances: prev?.balances ?? null, error: message(err), readAt: prev?.readAt ?? null, triedAt: startedAt, loading: false, absent: walletAbsent(err) };
          }),
      )
      .finally(() => inFlight.delete(key));
    inFlight.set(key, job);
    return job;
  }

  /** Reads every wallet not read (or tried) within maxAgeMs; resolves when those reads are in. 0 reads them all again, each read started after this call. */
  async function refresh(maxAgeMs = 0): Promise<void> {
    const who = owner();
    if (!who) return;
    const t = now();
    const jobs: Promise<void>[] = [];
    for (const account of accounts()) {
      for (const wallet of WALLETS) {
        const e = reads[keyOf(who, account.id, wallet.kind)];
        if (e?.triedAt != null && t - e.triedAt < maxAgeMs) continue;
        jobs.push(readOne(who, account, wallet, maxAgeMs === 0));
      }
    }
    await Promise.all(jobs);
  }

  const walletReads = createMemo((): WalletRead[] =>
    accounts().flatMap((account) =>
      WALLETS.flatMap((w) => {
        const b = entry(account.id, w.kind)?.balances;
        return b ? [{ account, wallet: w.kind, balances: b }] : [];
      }),
    ),
  );
  const holdings = createMemo(() => holdingsOf(walletReads()));
  const view = createMemo(() => assetRows(holdings(), (h) => prices.valueOf(h.exchange, h.currency, h.total)));
  /** Accounts whose spot wallet has not been read yet, with the error of the last try. */
  const missing = createMemo(() =>
    accounts()
      .filter((a) => !entry(a.id, 'spot')?.balances)
      .map((a) => ({ account: a, error: entry(a.id, 'spot')?.error ?? null })),
  );
  /** Wallets whose last read failed: spot always, the others unless the exchange has no such wallet (a lasting failure before any success). */
  const failures = createMemo((): ReadFailure[] =>
    accounts().flatMap((account) =>
      WALLETS.flatMap((w) => {
        const e = entry(account.id, w.kind);
        if (!e?.error || (w.kind !== 'spot' && e.readAt === null && e.absent)) return [];
        return [{ account, wallet: w.kind, error: e.error, cached: e.balances !== null }];
      }),
    ),
  );
  const refreshing = createMemo(() => accounts().some((a) => WALLETS.some((w) => entry(a.id, w.kind)?.loading)));
  /** Every wallet has had its first read: each spot wallet read, each other wallet read or found missing (a lasting failure without a success). */
  const complete = createMemo(() => {
    const list = accounts();
    return (
      list.length > 0 &&
      list.every(
        (a) =>
          !!entry(a.id, 'spot')?.balances &&
          WALLETS.every((w) => {
            if (w.kind === 'spot') return true;
            const d = entry(a.id, w.kind);
            return !!d && (d.readAt !== null || (d.error !== null && d.absent && !d.loading));
          }),
      )
    );
  });

  /**
   * Every wallet a snapshot must count was read successfully within maxAgeMs
   * of `at`: each spot wallet, and each other wallet that has ever been read
   * (one that only ever failed for good is taken as missing on that exchange;
   * a timeout or a rate limit keeps the snapshot waiting).
   */
  function readyAt(at: number, maxAgeMs: number): boolean {
    const list = accounts();
    if (list.length === 0) return false;
    for (const a of list) {
      for (const w of WALLETS) {
        const e = entry(a.id, w.kind);
        if (!e || e.loading) return false;
        if (w.kind !== 'spot' && e.readAt === null && e.error && e.absent) continue;
        if (e.error || e.readAt === null || at - e.readAt > maxAgeMs) return false;
      }
    }
    return true;
  }

  // Prices of the coins held: taken when a coin appears and again every TTL while the page is visible.
  const [clock, setClock] = createSignal(0);
  const timer = setInterval(() => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') setClock((c) => c + 1);
  }, USD_PRICE_TTL_MS / 2);
  onCleanup(() => clearInterval(timer));
  createEffect(
    () => [clock(), [...new Set(holdings().map((h) => priceKey(h.exchange, h.currency)))].sort().join(',')] as const,
    () => {
      prices.want(holdings());
    },
  );

  return {
    signedIn: deps.signedIn,
    owner,
    accounts,
    refresh,
    refreshing,
    rows: () => view().rows,
    total: () => view().total,
    missing,
    failures,
    complete,
    readyAt,
    holdings,
    prices,
  };
}

export type Portfolio = ReturnType<typeof createPortfolio>;
