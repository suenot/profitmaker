import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { ArrowDown, ArrowUp, LoaderCircle, RefreshCw, Search, User, Wallet } from 'lucide';
import { assetRows, type Holding } from '../../portfolio/holdings';
import { STALE_PRICE_HINT } from '../../portfolio/prices';
import { fmtQty } from '../../lib/qty';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { NoAccounts } from '../NoAccounts';
import { CoinIcon, Donut, fmtUsd } from '../portfolio/parts';
import { readUserBalancesConfig } from './config';
import { balanceRows, byAccount, sortRows, withoutSmall, type BalanceRow, type Sort, type SortKey } from './model';

/** Balances read longer ago than this are read again when the widget opens. */
const OPEN_MAX_AGE_MS = 60_000;

const COLUMNS: { key: SortKey; label: string; class: string }[] = [
  { key: 'currency', label: 'Asset', class: 'min-w-0 flex-[1.6] text-left' },
  { key: 'wallet', label: 'Wallet', class: 'w-24 text-center' },
  { key: 'free', label: 'Free', class: 'min-w-0 flex-1 text-right' },
  { key: 'used', label: 'Locked', class: 'min-w-0 flex-1 text-right' },
  { key: 'total', label: 'Total', class: 'min-w-0 flex-1 text-right' },
  { key: 'usd', label: 'USD Value', class: 'min-w-0 flex-[1.2] text-right' },
];

/**
 * User Balances: every balance of the user's exchange accounts (or of one),
 * a coin per wallet per account, with its free, locked and total amounts and
 * USD value, as a sortable table (optionally in a section per account) or a
 * pie by asset. The data and prices are the app's portfolio
 * (`src/portfolio`), shared with Balance and the balance footer.
 */
export default function UserBalancesBody(props: WidgetEnv) {
  const p = props.portfolio;
  const cfg = createMemo(() => readUserBalancesConfig(props.widget().config));
  createEffect(
    () => p.accounts().map((a) => a.id).join(','),
    (ids) => {
      if (ids) void p.refresh(OPEN_MAX_AGE_MS);
    },
  );
  const holdings = createMemo((): Holding[] => {
    const id = cfg().accountId;
    const all = p.holdings();
    if (id === 'all') return all;
    const one = all.filter((h) => h.accountId === id);
    // An account the settings name that is gone shows all, like the React widget.
    return p.accounts().some((a) => a.id === id) ? one : all;
  });
  const value = (h: Holding) => p.prices.valueOf(h.exchange, h.currency, h.total);
  const valued = createMemo(() => balanceRows(holdings(), value));
  const [sort, setSort] = createSignal<Sort>({ key: 'usd', desc: true });
  const [query, setQuery] = createSignal('');
  const shown = createMemo(() => {
    const rows = cfg().hideSmall ? withoutSmall(valued().rows, cfg().smallUsd) : valued().rows;
    const q = query().trim().toLowerCase();
    const found = q ? rows.filter((r) => [r.h.currency, r.h.label, r.h.exchange, r.h.wallet].some((s) => s.toLowerCase().includes(q))) : rows;
    return sortRows(found, sort());
  });
  const sections = createMemo(() => byAccount(shown()));
  const assets = createMemo(() => assetRows(holdings(), value).rows);
  const notes = createMemo(() => {
    const out: string[] = [];
    const missing = p.missing();
    if (missing.length > 0) out.push(`${missing.length} of ${p.accounts().length} accounts not loaded${missing[0]?.error ? `: ${missing[0].error}` : ''}`);
    for (const f of p.failures()) {
      const who = f.account.label || f.account.exchange;
      if (f.cached) out.push(`Refresh failed for ${who} (${f.wallet}): ${f.error}. Showing the last balances.`);
      else if (f.wallet !== 'spot') out.push(`Could not read ${who} (${f.wallet}): ${f.error}`);
    }
    const hidden = valued().rows.length - shown().length;
    if (hidden > 0) out.push(`${hidden} balances under $${cfg().smallUsd} hidden`);
    return out;
  });
  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== 'currency' && key !== 'account' && key !== 'wallet' }));

  return (
    <Show when={p.signedIn()} fallback={<EmptyState icon={User} title="Not signed in" text="Sign in with your MarketMaker account to view balances" />}>
      <Show
        when={p.accounts().length > 0}
        fallback={<NoAccounts system={props.system} text="Add an exchange account to view balances" />}
      >
        <div class="flex h-full min-h-0 flex-col text-terminal-text" data-pm-user-balances="" data-pm-differs="user-balances">
          <div class="mb-2 flex items-center gap-2 text-xs text-terminal-muted">
            <label class="relative flex-1">
              <span class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2">
                <Icon icon={Search} size={14} />
              </span>
              <input
                type="text"
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
                class="w-full rounded-md border border-terminal-border bg-terminal-accent/30 py-1.5 pl-8 pr-2 text-xs text-terminal-text"
                placeholder="Search balances…"
                aria-label="Search balances"
              />
            </label>
            <span class="shrink-0">
              {shown().length} · {cfg().accountId === 'all' ? `${p.accounts().length} account${p.accounts().length === 1 ? '' : 's'}` : (holdings()[0]?.label ?? 'one account')}
            </span>
            <button
              type="button"
              title="Refresh balances"
              aria-label="Refresh balances"
              class="rounded p-1.5 hover:bg-terminal-accent/50 disabled:opacity-50"
              disabled={p.refreshing()}
              onClick={() => void p.refresh(0)}
            >
              <Icon icon={RefreshCw} size={14} class={p.refreshing() ? 'animate-spin' : ''} />
            </button>
          </div>
          <For each={notes()}>{(n) => <p class="mb-1 text-xs text-amber-500">{n}</p>}</For>

          <Show
            when={shown().length > 0}
            fallback={
              <div class="flex flex-1 flex-col items-center justify-center text-sm text-terminal-muted">
                <Show
                  when={p.refreshing()}
                  fallback={
                    <>
                      <Icon icon={Wallet} size={32} class="mb-2 text-terminal-text/60" />
                      {query().trim() ? 'No matching balances found' : 'No balances available'}
                    </>
                  }
                >
                  <Icon icon={LoaderCircle} size={24} class="mb-2 animate-spin" />
                  Loading balances…
                </Show>
              </div>
            }
          >
            <Show
              when={cfg().displayType === 'table'}
              fallback={
                <div class="flex min-h-0 flex-1 flex-col items-center gap-3 overflow-auto" data-pm-user-balances-pie="">
                  <Donut rows={assets()} />
                  <div class="w-full max-w-sm text-xs">
                    <For each={assets()}>
                      {(a) => (
                        <div class="flex items-center gap-2 py-1">
                          <span class="h-2.5 w-2.5 rounded-full" style={{ 'background-color': a.color }} />
                          <span class="flex-1">{a.currency}</span>
                          <span class="tabular-nums">{a.unpriced ? '-' : fmtUsd(a.usdValue)}</span>
                          <span class="w-12 text-right text-terminal-muted tabular-nums">{a.pct.toFixed(1)}%</span>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              }
            >
              <div class="min-h-0 flex-1 overflow-auto">
                <div class="min-w-[560px] text-xs">
                  <div class="sticky top-0 z-10 flex items-center border-b border-terminal-border bg-terminal-widget px-2 py-2 font-medium text-terminal-muted">
                    <For each={COLUMNS}>
                      {(c) => (
                        <button type="button" class={['flex items-center gap-1 hover:text-terminal-text', c.class, c.class.includes('text-right') ? 'justify-end' : c.class.includes('text-center') ? 'justify-center' : '']} onClick={() => toggleSort(c.key)} aria-label={`Sort by ${c.label}`}>
                          {c.label}
                          <Show when={sort().key === c.key}>
                            <Icon icon={sort().desc ? ArrowDown : ArrowUp} size={10} />
                          </Show>
                        </button>
                      )}
                    </For>
                    <div class="w-14 text-right">Share</div>
                  </div>
                  <Show when={cfg().groupByAccount} fallback={<For each={shown()}>{(r) => <BalanceLine row={r} rate={p.prices.price(r.h.exchange, r.h.currency)?.rate} />}</For>}>
                    <For each={sections()}>
                      {(s) => (
                        <div data-pm-balance-section={s.accountId}>
                          <div class="flex items-center justify-between bg-terminal-accent/20 px-2 py-1.5 font-medium">
                            <span>
                              {s.label}
                              <span class="ml-1 text-terminal-muted">{s.label === s.exchange ? '' : s.exchange}</span>
                            </span>
                            <span class="tabular-nums text-emerald-500">{fmtUsd(s.usd)}</span>
                          </div>
                          <For each={s.rows}>{(r) => <BalanceLine row={r} rate={p.prices.price(r.h.exchange, r.h.currency)?.rate} />}</For>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
              </div>
            </Show>
          </Show>

          <Show when={cfg().showTotal && valued().rows.length > 0}>
            <div class="mt-2 flex items-center justify-between border-t border-terminal-border pt-2 text-sm" data-pm-user-balances-total="">
              <span class="text-terminal-muted">Total{valued().total.unpriced > 0 ? ` (${valued().total.unpriced} without a USD price not counted)` : ''}</span>
              <span class={['font-medium tabular-nums', valued().total.stale ? 'text-amber-500' : 'text-emerald-500']} title={valued().total.stale ? STALE_PRICE_HINT : undefined}>
                <Show when={!(valued().total.loading && valued().total.usd === 0)} fallback={<Icon icon={LoaderCircle} size={14} class="animate-spin" />}>
                  {fmtUsd(valued().total.usd)}
                </Show>
              </span>
            </div>
          </Show>
        </div>
      </Show>
    </Show>
  );
}

function BalanceLine(props: { row: BalanceRow; rate: string | undefined }) {
  const h = () => props.row.h;
  const usd = () => props.row.usd;
  return (
    <div class="flex items-center border-b border-terminal-border/30 px-2 py-2 hover:bg-terminal-accent/10" data-pm-balance-row={h().key}>
      <div class="flex min-w-0 flex-[1.6] items-center gap-2">
        <CoinIcon currency={h().currency} />
        <div class="min-w-0">
          <div class="truncate font-medium">{h().currency}</div>
          <div class="truncate text-[11px] text-terminal-muted">
            {h().exchange}
            {h().label === h().exchange ? '' : ` • ${h().label}`}
          </div>
        </div>
      </div>
      <div class="w-24 text-center">
        <span class={['rounded px-2 py-0.5 text-[11px] font-medium', h().wallet === 'spot' ? 'bg-terminal-positive/15 text-terminal-positive' : 'bg-blue-500/15 text-blue-400']}>
          {h().wallet.toUpperCase()}
        </span>
      </div>
      <div class="min-w-0 flex-1 truncate text-right tabular-nums">{fmtQty(h().free)}</div>
      <div class="min-w-0 flex-1 truncate text-right tabular-nums text-terminal-muted">{fmtQty(h().used)}</div>
      <div class="min-w-0 flex-1 truncate text-right font-medium tabular-nums">{fmtQty(h().total)}</div>
      <div class="min-w-0 flex-[1.2] text-right">
        <div class={['truncate tabular-nums', usd().stale ? 'text-amber-500' : 'text-emerald-500']} title={usd().stale ? STALE_PRICE_HINT : undefined}>
          <Show when={!usd().loading} fallback={<Icon icon={LoaderCircle} size={12} class="ml-auto animate-spin" />}>
            {usd().value === undefined ? '-' : fmtUsd(usd().value!)}
          </Show>
        </div>
        <div class="truncate text-[11px] text-terminal-muted">{props.rate ?? (usd().value === undefined ? 'no USD market' : 'USD')}</div>
      </div>
      <div class="w-14 text-right text-terminal-muted tabular-nums">{props.row.share ? `${props.row.share.toFixed(1)}%` : '-'}</div>
    </div>
  );
}
