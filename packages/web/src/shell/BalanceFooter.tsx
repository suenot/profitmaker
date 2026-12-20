import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { BALANCE_MAX_AGE_MS, US_PER_MS, formatPct, formatUsd, isSnapshotDue, nowUs, previousDayStartUs, todayChange, type PortfolioSnapshot } from '../portfolio/history';
import type { Portfolio } from '../portfolio/service';
import { snapshotStore, type SnapshotStore } from '../portfolio/snapshots';

const CLOCK_MS = 60_000;

/**
 * Balance footer (React: BottomLeftInfo, #39): the user's portfolio in USD
 * across every account and today's change. While the page is open it reads
 * stale balances once an hour and stores a snapshot of the total; the change
 * is measured from yesterday's last snapshot. Hidden until a total is known.
 */
export function BalanceFooter(props: { portfolio: Portfolio; userId: () => string | null; store?: SnapshotStore }) {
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

  // Snapshots of this user from yesterday on; read again for another user or day.
  const sinceUs = createMemo(() => previousDayStartUs(nowUs(clockMs())));
  const [snapshots, setSnapshots] = createSignal<PortfolioSnapshot[]>([]);
  createEffect(
    () => [props.userId(), sinceUs()] as const,
    ([user, since]) => {
      setSnapshots([]);
      if (!user) return;
      let current = true;
      store.list(user, since).then(
        (rows) => current && setSnapshots(rows),
        () => undefined,
      );
      return () => {
        current = false;
      };
    },
  );

  const total = () => p.total();
  const accounts = () => p.accounts().length;
  const due = createMemo(() => {
    const list = snapshots();
    return accounts() > 0 && isSnapshotDue(list[list.length - 1]?.ts_us, nowUs(clockMs()));
  });
  const complete = () => accounts() > 0 && p.missing().length === 0 && !total().loading;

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

  // The hourly snapshot, once every account was read recently and priced.
  let writing = false;
  createEffect(
    () => [due() && complete(), props.userId(), p.oldestReadAt(), total().total] as const,
    ([ready, user, oldest, sum]) => {
      if (!ready || !user || writing || Date.now() - oldest > BALANCE_MAX_AGE_MS) return;
      const snapshot: PortfolioSnapshot = { ts_us: nowUs(), total_usd: sum };
      writing = true;
      store
        .add(user, snapshot)
        .then(() => setSnapshots((prev) => [...prev, snapshot]))
        .catch(() => undefined)
        .finally(() => {
          writing = false;
        });
    },
  );

  const missing = () => p.missing().length;
  // A change is shown only for a complete total: a partial one would read as a loss.
  const change = createMemo(() => (missing() === 0 ? todayChange(snapshots(), total().total, nowUs(clockMs())) : null));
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
