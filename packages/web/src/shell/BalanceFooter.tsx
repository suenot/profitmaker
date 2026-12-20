import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { BALANCE_MAX_AGE_MS, US_PER_MS, formatPct, formatUsd, isSnapshotDue, nowUs, previousDayStartUs, todayChange, type PortfolioSnapshot } from '../portfolio/history';
import type { Portfolio } from '../portfolio/service';
import { snapshotStore, type SnapshotStore } from '../portfolio/snapshots';

const CLOCK_MS = 60_000;

/**
 * Balance footer (React: BottomLeftInfo, #39): the user's portfolio in USD
 * across every account and today's change. While the page is open it reads
 * stale balances once an hour and stores a snapshot of the total under the
 * portfolio's owner; the change is measured from yesterday's last snapshot.
 * Hidden until a total is known.
 */
export function BalanceFooter(props: { portfolio: Portfolio; store?: SnapshotStore }) {
  const store = props.store ?? snapshotStore();
  const p = props.portfolio;
  const [clockMs, setClockMs] = createSignal(Date.now());
  const tick = () => {
    if (document.visibilityState === 'visible') setClockMs(Date.now());
  };
  const timer = setInterval(tick, CLOCK_MS);
  document.addEventListener('visibilitychange', tick);
  onCleanup(() => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', tick);
  });

  // The first read of each account's wallets, once the accounts are known.
  createEffect(
    () => p.accounts().map((a) => a.id).join(','),
    (ids) => {
      if (ids) void p.refresh(Infinity);
    },
  );

  // Snapshots of the owner from yesterday on, read again for another owner or day.
  // Until they are in, nothing counts as due: a write must not race the history.
  const historyKey = createMemo(() => {
    const who = p.owner();
    return who ? JSON.stringify([who, previousDayStartUs(nowUs(clockMs()))]) : '';
  });
  const [history, setHistory] = createSignal<{ key: string; rows: PortfolioSnapshot[] } | null>(null);
  // A failed read is not an empty history: it stays unknown (no snapshot) and is read again a minute later.
  const [historyTry, setHistoryTry] = createSignal(0);
  createEffect(
    () => [historyKey(), historyTry()] as const,
    ([key]) => {
      if (!key) return;
      const [who, since] = JSON.parse(key) as [string, number];
      let current = true;
      let retry: ReturnType<typeof setTimeout> | undefined;
      store.list(who, since).then(
        (rows) => current && setHistory({ key, rows }),
        () => {
          if (current) retry = setTimeout(() => setHistoryTry((n) => n + 1), CLOCK_MS);
        },
      );
      return () => {
        current = false;
        clearTimeout(retry);
      };
    },
  );
  const snapshots = () => {
    const h = history();
    return h && h.key === historyKey() ? h.rows : null;
  };

  const total = () => p.total();
  const accounts = () => p.accounts().length;
  const due = createMemo(() => {
    const list = snapshots();
    return list !== null && accounts() > 0 && isSnapshotDue(list[list.length - 1]?.ts_us, nowUs(clockMs()));
  });

  // Once due, read again the balances older than BALANCE_MAX_AGE_MS (at most that often while a read keeps failing).
  let lastRefreshMs = -Infinity;
  createEffect(
    () => [due(), clockMs()] as const,
    ([isDue, at]) => {
      if (!isDue || at - lastRefreshMs < BALANCE_MAX_AGE_MS) return;
      lastRefreshMs = at;
      void p.refresh(BALANCE_MAX_AGE_MS);
    },
  );

  // The hourly snapshot, once every wallet was read recently and every price taken fresh
  // (a price that failed or is stale would make a wrong baseline and a false change later).
  let writing = false;
  createEffect(
    () => {
      const t = total();
      const ready = due() && !t.loading && !t.stale && t.failed === 0 && p.readyAt(Date.now(), BALANCE_MAX_AGE_MS);
      return [ready, historyKey(), t.total] as const;
    },
    ([ready, key, sum]) => {
      if (!ready || !key || writing) return;
      const [who] = JSON.parse(key) as [string];
      const snapshot: PortfolioSnapshot = { ts_us: nowUs(), total_usd: sum };
      writing = true;
      store
        .add(who, snapshot)
        // Into the history shown only if it is still this owner's and day's.
        .then(() => setHistory((h) => (h && h.key === key ? { key, rows: [...h.rows, snapshot] } : h)))
        .catch(() => undefined)
        .finally(() => {
          writing = false;
        });
    },
  );

  const missing = () => p.missing().length;
  // A change is shown only for a complete valuation: every wallet read once, no price
  // still loading or failed (a coin with no USD market stays out of both totals alike).
  const change = createMemo(() => {
    const list = snapshots();
    const t = total();
    return list && p.complete() && !t.loading && t.failed === 0 ? todayChange(list, t.total, nowUs(clockMs())) : null;
  });
  const notes = () =>
    [
      missing() > 0 ? `${missing()} of ${accounts()} accounts not loaded` : '',
      total().unpriced > 0 ? `${total().unpriced} holdings without a USD price are not counted` : '',
      change() ? `Today: change since ${new Date(change()!.since_us / US_PER_MS).toLocaleString()}` : '',
    ]
      .filter(Boolean)
      .join('\n');

  return (
    <Show when={accounts() > 0 && missing() < accounts() && !total().loading}>
      <div
        class="flex items-center rounded-md bg-terminal-accent/30 px-3 py-1 text-xs tabular-nums text-terminal-muted"
        title={notes() || undefined}
        aria-label="Portfolio balance"
        data-pm-balance-footer=""
      >
        <span>
          {formatUsd(total().total)}
          {missing() > 0 ? '*' : ''}
        </span>
        <Show when={change()}>
          {(c) => (
            <>
              <span class="mx-2">|</span>
              <span>
                Today <span class={c().change < 0 ? 'text-terminal-negative' : 'text-terminal-positive'}>{formatUsd(c().change, true)}</span>
                <Show when={c().pct !== undefined}>
                  <span> ({formatPct(c().pct!)})</span>
                </Show>
              </span>
            </>
          )}
        </Show>
      </div>
    </Show>
  );
}
