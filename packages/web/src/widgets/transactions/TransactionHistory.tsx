import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { LoaderCircle, RefreshCw, Search, User, Wallet } from 'lucide';
import { formatClock, formatDay } from '../../lib/time';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { NoAccounts } from '../NoAccounts';
import { LEDGER_LIMIT, createLedger, type LedgerRow } from './ledger';
import { fmtQty, groupByDay, matches, signedAmount, typeMeta } from './model';

/** Movements read longer ago than this are read again when the widget opens. */
const OPEN_MAX_AGE_MS = 60_000;

/**
 * Transaction History: the balance movements (deposits, withdrawals,
 * transfers, trades, fees, funding) of every exchange account of the user,
 * newest first, grouped by day, with a search. Read through
 * `account.ledger` on open and on the refresh button, never polled; the
 * accounts and their owner are the app's portfolio.
 */
export default function TransactionHistoryBody(props: WidgetEnv) {
  const p = props.portfolio;
  const ledger = createLedger({ bus: props.bus, owner: p.owner, accounts: p.accounts });
  createEffect(
    () => p.accounts().map((a) => a.id).join(','),
    (ids) => {
      if (ids) void ledger.refresh(OPEN_MAX_AGE_MS);
    },
  );
  // Today and Yesterday move at midnight even when nothing is read.
  const [nowMs, setNowMs] = createSignal(Date.now());
  const timer = setInterval(() => setNowMs(Date.now()), 60_000);
  onCleanup(() => clearInterval(timer));
  const tz = () => props.prefs.state.tz;
  const [query, setQuery] = createSignal('');
  const filtered = createMemo(() => ledger.rows().filter((r) => matches(r, query())));
  const groups = createMemo(() => groupByDay(filtered(), nowMs() * 1000, tz()));
  const notes = createMemo(() => {
    const out: string[] = [];
    for (const f of ledger.failures()) {
      out.push(
        f.cached
          ? `Refresh failed for ${f.account.label || f.account.exchange} (${f.wallet}): ${f.error}. Showing the last movements.`
          : `Could not read ${f.account.label || f.account.exchange}${f.wallet === 'spot' ? '' : ` (${f.wallet})`}: ${f.error}`,
      );
    }
    if (ledger.truncated()) out.push(`The latest ${LEDGER_LIMIT} movements of each wallet are shown`);
    return out;
  });
  const refresh = () => void ledger.refresh(0);

  return (
    <Show
      when={p.signedIn()}
      fallback={<EmptyState icon={User} title="Not signed in" text="Sign in with your MarketMaker account to view transactions" />}
    >
      <Show
        when={p.accounts().length > 0}
        fallback={<NoAccounts system={props.system} text="Add an exchange account to view transactions" />}
      >
        <div class="flex h-full min-h-0 flex-col text-terminal-text" data-pm-ledger="" data-pm-differs="transaction-history">
          <div class="mb-4 flex items-center justify-between gap-2">
            <label class="relative flex-grow">
              <span class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
                <Icon icon={Search} size={16} class="text-terminal-muted" />
              </span>
              <input
                type="text"
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
                class="w-full rounded-md border border-terminal-border bg-terminal-accent/30 py-2 pl-10 pr-3 text-sm"
                placeholder="Search transactions…"
                aria-label="Search transactions"
              />
            </label>
            <button
              type="button"
              title="Refresh"
              aria-label="Refresh transactions"
              class="rounded p-2 hover:bg-terminal-accent/50 disabled:opacity-50"
              disabled={ledger.loading()}
              onClick={refresh}
            >
              <Icon icon={RefreshCw} size={16} class={`text-terminal-muted ${ledger.loading() ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <Show when={!ledger.failed()}>
            <For each={notes()}>{(n) => <p class="mb-1 text-xs text-amber-500">{n}</p>}</For>
          </Show>

          <div class="min-h-0 flex-grow overflow-auto">
            <Show
              when={groups().length > 0}
              fallback={
                <div class="flex h-full flex-col items-center justify-center text-center text-sm text-terminal-muted">
                  <Show
                    when={!ledger.failed()}
                    fallback={
                      <>
                        <p class="mb-2 text-red-500">Error: {ledger.failures()[0]?.error}</p>
                        <button type="button" class="rounded bg-terminal-accent/20 px-3 py-1 text-xs hover:bg-terminal-accent/30" onClick={refresh}>
                          Retry
                        </button>
                      </>
                    }
                  >
                    <Show
                      when={!(ledger.loading() && ledger.rows().length === 0)}
                      fallback={
                        <>
                          <Icon icon={LoaderCircle} size={24} class="mb-2 animate-spin" />
                          Loading transactions…
                        </>
                      }
                    >
                      <Icon icon={Wallet} size={32} class="mb-2 text-terminal-text/60" />
                      {ledger.rows().length === 0 ? 'No transactions found' : 'No matches'}
                    </Show>
                  </Show>
                </div>
              }
            >
              <For each={groups()}>
                {(g) => (
                  <div class="mb-4">
                    <div class="mb-2 text-sm font-medium">{g.day}</div>
                    <For each={g.rows}>{(r) => <Movement row={r} tz={tz()} />}</For>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </div>
      </Show>
    </Show>
  );
}

function Movement(props: { row: LedgerRow; tz: string }) {
  const e = () => props.row.entry;
  const meta = () => typeMeta(e().type);
  const details = () => {
    const r = props.row;
    const parts = [r.account.exchange];
    if (r.account.label) parts.push(r.account.label);
    parts.push(r.wallet);
    const status = e().status;
    if (status && status !== 'ok') parts.push(status);
    const fee = e().fee;
    if (fee && fee.cost) parts.push(`fee ${fmtQty(fee.cost)} ${fee.currency}`);
    return parts.join(' • ');
  };
  const tone = () => (e().direction === 'out' ? 'text-terminal-negative' : e().direction === 'in' ? 'text-terminal-positive' : 'text-terminal-text');
  return (
    <div class="flex items-center border-b border-terminal-border/20 py-3 hover:bg-terminal-accent/10" data-pm-movement={e().type}>
      <div class="mr-3 rounded-full bg-terminal-accent/30 p-1">
        <Icon icon={meta().icon} size={18} class={meta().color} />
      </div>
      <div class="min-w-0 flex-grow">
        <div class="truncate text-sm" title={e().reference_id ? `Reference ${e().reference_id}` : undefined}>
          {meta().label}
        </div>
        <div class="truncate text-xs text-terminal-muted">{details()}</div>
      </div>
      <div class="pl-2 text-right">
        <div
          class={['text-sm tabular-nums', tone()]}
          title={e().balance_after === null ? undefined : `Balance after: ${fmtQty(e().balance_after!)} ${e().currency}`}
        >
          {signedAmount(e())}
        </div>
        <div class="text-xs text-terminal-muted tabular-nums" title={`${formatDay(e().ts_us, props.tz)} ${formatClock(e().ts_us, { tz: props.tz, precision: 'ms' })}`}>
          {formatClock(e().ts_us, { tz: props.tz, precision: 's' })}
        </div>
      </div>
    </div>
  );
}
