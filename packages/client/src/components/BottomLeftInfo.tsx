import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useBalanceMap, useDataProviderPick } from '../store/dataProviderSelectors';
import { useUserStore, type ExchangeAccount } from '../store/userStore';
import type { WalletType } from '../types/dataProviders';
import {
  createListedSpotMarketLoader,
  usdPriceKey,
  usdValueOf,
  useUsdUnitPrices,
} from './widgets/userBalancePricing';
import {
  BALANCE_MAX_AGE_MS,
  formatPct,
  formatUsd,
  isSnapshotDue,
  nowUs,
  previousDayStartUs,
  sumPortfolio,
  todayChange,
  US_PER_MS,
  type PortfolioSnapshot,
} from './portfolio/portfolioHistory';
import { getSnapshotStore } from './portfolio/portfolioSnapshotStore';

const WALLETS: WalletType[] = ['trading', 'funding'];
const EMPTY_ACCOUNTS: ExchangeAccount[] = [];
const CLOCK_MS = 60_000;

/** Date.now(), advanced every minute while the page is visible and on return to it. */
const useMinuteClock = (): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    };
    const id = setInterval(tick, CLOCK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return now;
};

/**
 * Balance footer (#39): the active user's portfolio in USD across all accounts
 * and wallets, and today's change. While the page is open it re-reads stale
 * balances once an hour and stores a snapshot of the total in IndexedDB; the
 * change is measured from yesterday's last snapshot.
 */
const BottomLeftInfo: React.FC = () => {
  const { users, activeUserId } = useUserStore();
  const accounts = users.find((u) => u.id === activeUserId)?.accounts ?? EMPTY_ACCOUNTS;
  const { initializeBalanceData, getTickerWithRefresh, getSymbolsForExchange, activeProviderId } = useDataProviderPick(
    'initializeBalanceData',
    'getTickerWithRefresh',
    'getSymbolsForExchange',
    'activeProviderId',
  );
  const balanceMap = useBalanceMap();
  const clockMs = useMinuteClock();

  const getListedSpotMarkets = useMemo(
    () => createListedSpotMarketLoader(getSymbolsForExchange),
    // A new provider can list other markets: start a fresh catalog cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProviderId, getSymbolsForExchange],
  );

  const book = useMemo(() => {
    const holdings: Array<{ exchange: string; currency: string; amount: number }> = [];
    let missing = 0;
    let oldestReadMs = Infinity;
    for (const account of accounts) {
      let read = false;
      for (const wallet of WALLETS) {
        const entry = balanceMap[account.id]?.[wallet];
        if (!entry) continue;
        read = true;
        oldestReadMs = Math.min(oldestReadMs, entry.timestamp ?? 0);
        for (const b of entry.balances) {
          if (b.total > 0) holdings.push({ exchange: account.exchange, currency: b.currency, amount: b.total });
        }
      }
      if (!read) missing += 1;
    }
    return { holdings, missing, oldestReadMs };
  }, [accounts, balanceMap]);

  const prices = useUsdUnitPrices(book.holdings, getListedSpotMarkets, getTickerWithRefresh);
  const total = useMemo(
    () => sumPortfolio(book.holdings.map((h) => usdValueOf(h.currency, h.amount, prices.get(usdPriceKey(h.exchange, h.currency))))),
    [book.holdings, prices],
  );

  // Snapshots of this user from yesterday on; reloaded on a user or day change.
  const [snapshots, setSnapshots] = useState<PortfolioSnapshot[]>([]);
  const sinceUs = previousDayStartUs(nowUs(clockMs));
  useEffect(() => {
    setSnapshots([]);
    if (!activeUserId) return;
    let cancelled = false;
    getSnapshotStore()
      .list(activeUserId, sinceUs)
      .then((rows) => {
        if (!cancelled) setSnapshots(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeUserId, sinceUs]);

  const lastSnapshotUs = snapshots.length > 0 ? snapshots[snapshots.length - 1].ts_us : undefined;
  const due = accounts.length > 0 && isSnapshotDue(lastSnapshotUs, nowUs(clockMs));
  const complete = accounts.length > 0 && book.missing === 0 && !total.loading;

  // Once due, re-read balances older than BALANCE_MAX_AGE_MS (at most every
  // BALANCE_MAX_AGE_MS while a read keeps failing).
  const lastRefreshMs = useRef(-Infinity);
  useEffect(() => {
    if (!due || clockMs - lastRefreshMs.current < BALANCE_MAX_AGE_MS) return;
    const stale = accounts.flatMap((account) =>
      WALLETS.filter((wallet) => {
        const read = balanceMap[account.id]?.[wallet]?.timestamp;
        return read === undefined || clockMs - read > BALANCE_MAX_AGE_MS;
      }).map((wallet) => [account.id, wallet] as const),
    );
    if (stale.length === 0) return;
    lastRefreshMs.current = clockMs;
    void Promise.allSettled(stale.map(([id, wallet]) => initializeBalanceData(id, wallet)));
  }, [due, clockMs, accounts, balanceMap, initializeBalanceData]);

  // Write the hourly snapshot once every account was read recently and priced.
  const writing = useRef(false);
  useEffect(() => {
    if (!due || !complete || !activeUserId || writing.current) return;
    if (clockMs - book.oldestReadMs > BALANCE_MAX_AGE_MS) return;
    const snapshot: PortfolioSnapshot = { ts_us: nowUs(), total_usd: total.total };
    writing.current = true;
    getSnapshotStore()
      .add(activeUserId, snapshot)
      .then(() => setSnapshots((prev) => [...prev, snapshot]))
      .catch(() => {})
      .finally(() => {
        writing.current = false;
      });
  }, [due, complete, activeUserId, clockMs, book.oldestReadMs, total.total]);

  if (accounts.length === 0 || book.missing === accounts.length || total.loading) {
    return null;
  }

  // A change is shown only for a complete total: a partial one would read as a loss.
  const change = book.missing === 0 ? todayChange(snapshots, total.total, nowUs(clockMs)) : null;
  const notes = [
    book.missing > 0 ? `${book.missing} of ${accounts.length} accounts not loaded` : '',
    total.unpriced > 0 ? `${total.unpriced} assets without a USD price are not counted` : '',
    change ? `Today: change since ${new Date(change.since_us / US_PER_MS).toLocaleString()}` : '',
  ].filter(Boolean);

  return (
    <div
      className="fixed left-2 bottom-2 z-[5000] bg-terminal-accent/30 text-terminal-muted px-3 py-1 rounded-md flex items-center text-xs tabular-nums"
      title={notes.join('\n') || undefined}
      aria-label="Portfolio balance"
    >
      <span>
        {formatUsd(total.total)}
        {book.missing > 0 ? '*' : ''}
      </span>
      {change && (
        <>
          <span className="mx-2">|</span>
          <span>
            Today{' '}
            <span className={change.change < 0 ? 'text-terminal-negative' : 'text-terminal-positive'}>
              {formatUsd(change.change, true)}
            </span>
            {change.pct !== undefined && <span className="text-terminal-muted"> ({formatPct(change.pct)})</span>}
          </span>
        </>
      )}
    </div>
  );
};

export default BottomLeftInfo;
