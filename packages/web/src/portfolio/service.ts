import { createEffect, createMemo, createSignal, createStore, onCleanup } from 'solid-js';
import type { Balances, ExchangeAccount } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import { WALLETS, assetRows, holdingsOf, type WalletKind, type WalletRead } from './holdings';
import { USD_PRICE_TTL_MS, createUsdPrices, priceKey } from './prices';

interface ReadEntry {
  balances: Balances | null;
  error: string | null;
  /** When the last successful read came in (Date.now()). */
  readAt: number | null;
  /** When the last read was started, successful or not. */
  triedAt: number | null;
  loading: boolean;
}

export interface PortfolioDeps {
  bus: Pick<Bus, 'query'>;
  /** The user's exchange accounts. */
  accounts: () => readonly ExchangeAccount[];
  signedIn: () => boolean;
  now?: () => number;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const readKey = (accountId: string, wallet: WalletKind) => `${accountId}|${wallet}`;

/**
 * The user's portfolio across every exchange account, shared by the Balance
 * widget and the balance footer. Balances are read through API v2 on demand
 * (`refresh`), never polled: an open Balance widget reads on open and on its
 * refresh button, the footer before its hourly snapshot. Values come from
 * `prices.ts`, re-priced every minute while the page is visible.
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
  const [reads, setReads] = createStore<Record<string, ReadEntry>>({});
  const inFlight = new Map<string, Promise<void>>();

  function readOne(account: ExchangeAccount, wallet: (typeof WALLETS)[number]): Promise<void> {
    const key = readKey(account.id, wallet.kind);
    const running = inFlight.get(key);
    if (running) return running;
    const startedAt = now();
    setReads((s) => {
      const prev = s[key];
      s[key] = { balances: prev?.balances ?? null, error: prev?.error ?? null, readAt: prev?.readAt ?? null, triedAt: startedAt, loading: true };
    });
    const job = deps.bus
      .query('account.balances', { account_id: account.id, exchange: account.exchange, market: wallet.market })
      .then(
        (balances) => setReads((s) => void (s[key] = { balances, error: null, readAt: now(), triedAt: startedAt, loading: false })),
        (err: unknown) =>
          setReads((s) => {
            const prev = s[key];
            // A failed read keeps the last good one: an exchange with no derivatives wallet fails that read every time.
            s[key] = { balances: prev?.balances ?? null, error: message(err), readAt: prev?.readAt ?? null, triedAt: startedAt, loading: false };
          }),
      )
      .finally(() => inFlight.delete(key));
    inFlight.set(key, job);
    return job;
  }

  /** Reads every wallet not read (or tried) within maxAgeMs; resolves when those reads are in. 0 reads them all again. */
  async function refresh(maxAgeMs = 0): Promise<void> {
    const t = now();
    const jobs: Promise<void>[] = [];
    for (const account of deps.accounts()) {
      for (const wallet of WALLETS) {
        const e = reads[readKey(account.id, wallet.kind)];
        if (e?.triedAt != null && t - e.triedAt < maxAgeMs) continue;
        jobs.push(readOne(account, wallet));
      }
    }
    await Promise.all(jobs);
  }

  const walletReads = createMemo((): WalletRead[] =>
    deps.accounts().flatMap((account) =>
      WALLETS.flatMap((w) => {
        const b = reads[readKey(account.id, w.kind)]?.balances;
        return b ? [{ account, wallet: w.kind, balances: b }] : [];
      }),
    ),
  );
  const holdings = createMemo(() => holdingsOf(walletReads()));
  const view = createMemo(() => assetRows(holdings(), (h) => prices.valueOf(h.exchange, h.currency, h.total)));
  /** Accounts whose spot wallet has not been read yet, with the error of the last try. */
  const missing = createMemo(() =>
    deps
      .accounts()
      .filter((a) => !reads[readKey(a.id, 'spot')]?.balances)
      .map((a) => ({ account: a, error: reads[readKey(a.id, 'spot')]?.error ?? null })),
  );
  const refreshing = createMemo(() => deps.accounts().some((a) => WALLETS.some((w) => reads[readKey(a.id, w.kind)]?.loading)));
  /** The oldest successful spot read across the accounts (Date.now() ms); Infinity before any. */
  const oldestReadAt = createMemo(() => {
    let oldest = Infinity;
    for (const a of deps.accounts()) {
      const at = reads[readKey(a.id, 'spot')]?.readAt;
      oldest = Math.min(oldest, at ?? -Infinity);
    }
    return oldest;
  });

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
    accounts: deps.accounts,
    refresh,
    refreshing,
    rows: () => view().rows,
    total: () => view().total,
    missing,
    oldestReadAt,
    holdings,
    prices,
  };
}

export type Portfolio = ReturnType<typeof createPortfolio>;
