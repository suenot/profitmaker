import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { ChevronRight, LoaderCircle, RefreshCw, User, Wallet } from 'lucide';
import { STALE_PRICE_HINT } from '../../portfolio/prices';
import type { AssetRow } from '../../portfolio/holdings';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { readPortfolioConfig } from './config';
import { sectorPath, slices } from './donut';

/** Balances read longer ago than this are read again when the widget opens. */
const OPEN_MAX_AGE_MS = 60_000;

/** Amounts as the React widget shows them: more decimals for small amounts. */
export function fmtAmount(n: number): string {
  if (!n) return '0';
  if (n < 0.001) return n.toFixed(8);
  if (n < 1) return n.toFixed(6);
  if (n < 1000) return n.toFixed(4);
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export const fmtUsd = (n: number): string => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const WALLET_LABEL = { spot: 'spot', derivatives: 'derivatives' } as const;

/**
 * Balance (React: Portfolio): the total USD value of every exchange account of
 * the user, the allocation by asset as a donut, and a table whose rows open
 * into the accounts and wallets that hold each asset. The data and prices are
 * the app's portfolio (`src/portfolio`), shared with the balance footer.
 */
export default function PortfolioBody(props: WidgetEnv) {
  const p = props.portfolio;
  const cfg = createMemo(() => readPortfolioConfig(props.widget().config));
  // Read on open and whenever the accounts change (a sign-in, another identity).
  createEffect(
    () => p.accounts().map((a) => a.id).join(','),
    (ids) => {
      if (ids) void p.refresh(OPEN_MAX_AGE_MS);
    },
  );
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (currency: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(currency)) next.add(currency);
      return next;
    });
  const rows = () => p.rows();
  const total = () => p.total();
  const shown = createMemo(() => {
    const min = cfg().minUsd;
    return min > 0 ? rows().filter((r) => r.loading || r.unpriced || r.usdValue >= min) : rows();
  });
  const notes = createMemo(() => {
    const out: string[] = [];
    const missing = p.missing();
    if (missing.length > 0) out.push(`${missing.length} of ${p.accounts().length} accounts not loaded${missing[0]?.error ? `: ${missing[0].error}` : ''}`);
    for (const f of p.failures().filter((x) => x.cached)) out.push(`Refresh failed for ${f.account.label || f.account.exchange} (${f.wallet}): ${f.error}. Showing the last balances.`);
    if (total().unpriced > 0) out.push(`${total().unpriced} holdings without a USD price are not counted`);
    const hidden = rows().length - shown().length;
    if (hidden > 0) out.push(`${hidden} assets under $${cfg().minUsd} hidden`);
    return out;
  });

  return (
    <Show
      when={p.signedIn()}
      fallback={<Empty icon={User} title="Not signed in" text="Sign in with your MarketMaker account to view your portfolio" />}
    >
      <Show
        when={p.accounts().length > 0}
        fallback={<Empty icon={Wallet} title="No exchange accounts" text="Add an exchange account to your MarketMaker profile to view your portfolio" />}
      >
        <div class="@container flex h-full min-h-0 flex-col text-terminal-text" data-pm-portfolio="" data-pm-differs="portfolio">
          <div class="mb-3 flex items-center justify-between">
            <div>
              <h3 class="text-base font-medium">Portfolio</h3>
              <p class="text-xs text-terminal-muted">
                Across {p.accounts().length} account{p.accounts().length === 1 ? '' : 's'}
              </p>
            </div>
            <button
              type="button"
              title="Refresh balances"
              aria-label="Refresh balances"
              class="rounded p-2 hover:bg-terminal-accent/50 disabled:opacity-50"
              disabled={p.refreshing()}
              onClick={() => void p.refresh(0)}
            >
              <Icon icon={RefreshCw} size={16} class={`text-terminal-muted ${p.refreshing() ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div class="mb-3 grid grid-cols-3 gap-3">
            <Kpi label="Total Value">
              <span
                class={['flex items-center gap-1', total().stale ? 'text-amber-500' : 'text-emerald-500']}
                title={total().stale ? `Some assets: ${STALE_PRICE_HINT.toLowerCase()}` : undefined}
                data-pm-portfolio-total=""
              >
                <Show when={!(total().loading && total().total === 0)} fallback={<Icon icon={LoaderCircle} size={16} class="animate-spin" />}>
                  {fmtUsd(total().total)}
                </Show>
              </span>
            </Kpi>
            <Kpi label="Assets">{rows().length}</Kpi>
            <Kpi label="Accounts">{p.accounts().length}</Kpi>
          </div>

          <For each={notes()}>{(n) => <p class="mb-1 text-xs text-amber-500">{n}</p>}</For>

          <Show
            when={rows().length > 0}
            fallback={
              <div class="flex flex-1 flex-col items-center justify-center text-center text-sm text-terminal-muted">
                <Show
                  when={p.refreshing()}
                  fallback={
                    <>
                      <Icon icon={Wallet} size={32} class="mb-2 text-terminal-text/60" />
                      No balances to show
                    </>
                  }
                >
                  <Icon icon={LoaderCircle} size={24} class="mb-2 animate-spin" />
                  Loading balances…
                </Show>
              </div>
            }
          >
            {/* Side by side once the widget is wide enough, so the table shows next to the donut. */}
            <div class="flex min-h-0 flex-1 flex-col @lg:flex-row @lg:gap-4">
            <Donut rows={rows()} />
            <div class="min-h-0 flex-1 overflow-auto">
              <div class="flex items-center border-b border-terminal-border px-2 py-2 text-xs font-medium text-terminal-muted">
                <div class="flex-1">Asset</div>
                <div class="flex-1 text-right">Amount</div>
                <div class="flex-1 text-right">Value</div>
                <div class="w-28 text-right">Allocation</div>
              </div>
              <For each={shown()}>
                {(r) => (
                  <div data-pm-asset={r.currency}>
                    <button
                      type="button"
                      aria-expanded={open().has(r.currency) ? 'true' : 'false'}
                      title={`${r.sources.length} holding${r.sources.length === 1 ? '' : 's'} of ${r.currency}`}
                      class="flex w-full items-center border-b border-terminal-border/20 px-2 py-2 text-left text-sm hover:bg-terminal-accent/10"
                      onClick={() => toggle(r.currency)}
                    >
                      <div class="flex min-w-0 flex-1 items-center gap-2">
                        <Icon icon={ChevronRight} size={14} class={`shrink-0 text-terminal-muted transition-transform ${open().has(r.currency) ? 'rotate-90' : ''}`} />
                        <span class="h-2.5 w-2.5 shrink-0 rounded-full" style={{ 'background-color': r.color }} />
                        <CoinIcon currency={r.currency} />
                        <span class="truncate font-medium">{r.currency}</span>
                        <span class="shrink-0 text-[10px] text-terminal-muted">{r.sources.length}×</span>
                      </div>
                      <div class="flex-1 truncate text-right tabular-nums">{fmtAmount(r.total)}</div>
                      <Value usd={r.usdValue} loading={r.loading} stale={r.stale} unpriced={r.unpriced && r.usdValue === 0} strong />
                      <Share pct={r.pct} color={r.color} />
                    </button>
                    <Show when={open().has(r.currency)}>
                      <div class="border-b border-terminal-border/20 bg-terminal-bg/40">
                        <For each={r.sources}>
                          {(s) => (
                            <div class="flex items-center px-2 py-1.5 text-xs hover:bg-terminal-accent/10" data-pm-asset-source={s.key}>
                              <div class="flex min-w-0 flex-1 items-center gap-2 pl-6">
                                <span class="h-1.5 w-1.5 shrink-0 rounded-full opacity-60" style={{ 'background-color': r.color }} />
                                <span class="truncate">{s.label}</span>
                                <span class="shrink-0 text-terminal-muted">{s.exchange}</span>
                                <span class="shrink-0 rounded bg-terminal-accent/40 px-1 text-[10px] text-terminal-muted">{WALLET_LABEL[s.wallet]}</span>
                              </div>
                              <div class="flex-1 truncate text-right tabular-nums" title={s.used > 0 ? `free ${fmtAmount(s.free)} · in orders ${fmtAmount(s.used)}` : undefined}>
                                {fmtAmount(s.total)}
                                <Show when={s.used > 0}>
                                  <span class="text-terminal-muted"> ({fmtAmount(s.used)} used)</span>
                                </Show>
                              </div>
                              <Value usd={s.usd.value ?? 0} loading={s.usd.loading} stale={!!s.usd.stale} unpriced={!s.usd.loading && s.usd.value === undefined} />
                              <Share pct={s.share} color={r.color} thin />
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </div>
            </div>
          </Show>
        </div>
      </Show>
    </Show>
  );
}

function Empty(props: { icon: typeof User; title: string; text: string }) {
  return (
    <div class="flex h-full flex-col items-center justify-center p-4 text-center">
      <Icon icon={props.icon} size={48} class="mb-4 text-terminal-text/80" />
      <h3 class="mb-2 text-lg font-medium text-terminal-text">{props.title}</h3>
      <p class="text-terminal-muted">{props.text}</p>
    </div>
  );
}

function Kpi(props: { label: string; children: import('@solidjs/web').JSX.Element }) {
  return (
    <div class="rounded-md bg-terminal-accent/20 p-3">
      <div class="mb-1 text-xs text-terminal-muted">{props.label}</div>
      <div class="text-xl font-semibold tabular-nums">{props.children}</div>
    </div>
  );
}

function Value(props: { usd: number; loading: boolean; stale: boolean; unpriced: boolean; strong?: boolean }) {
  return (
    <div
      class={['flex flex-1 items-center justify-end gap-1 tabular-nums', props.stale ? 'text-amber-500' : props.strong ? 'text-emerald-500' : 'text-terminal-muted']}
      title={props.stale ? STALE_PRICE_HINT : props.unpriced ? 'No USD market on this exchange: not counted' : undefined}
    >
      <Show when={!(props.loading && !props.usd)} fallback={<Icon icon={LoaderCircle} size={12} class="animate-spin" />}>
        {props.usd ? fmtUsd(props.usd) : '-'}
      </Show>
    </div>
  );
}

function Share(props: { pct: number; color: string; thin?: boolean }) {
  return (
    <div class="w-28 pl-3">
      <div class="flex items-center gap-2">
        <div class={['flex-grow overflow-hidden rounded-full bg-terminal-border/40', props.thin ? 'h-1' : 'h-1.5']}>
          <div class={['h-full rounded-full', { 'opacity-70': !!props.thin }]} style={{ width: `${Math.min(100, props.pct)}%`, 'background-color': props.color }} />
        </div>
        <span class={['w-10 text-right text-terminal-muted', props.thin ? 'text-[10px]' : 'text-xs']}>{props.pct.toFixed(1)}%</span>
      </div>
    </div>
  );
}

/** Coins whose logo failed to load in this page: rows are drawn again on each price update, and they do not ask again. */
const noLogo = new Set<string>();

/** The coin's logo from logos.marketmaker.cc; its first letters when there is none. */
function CoinIcon(props: { currency: string }) {
  const [failed, setFailed] = createSignal(noLogo.has(props.currency));
  return (
    <Show
      when={!failed()}
      fallback={
        <span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-terminal-accent/40 text-[10px] font-medium">{props.currency.slice(0, 3)}</span>
      }
    >
      <img
        src={`https://logos.marketmaker.cc/coin-logos/sm/${props.currency.toLowerCase()}.webp`}
        alt=""
        width={24}
        height={24}
        loading="lazy"
        class="h-6 w-6 shrink-0 rounded-full"
        onError={() => {
          noLogo.add(props.currency);
          setFailed(true);
        }}
      />
    </Show>
  );
}

/** The allocation: one slice per priced asset, the table below is its legend. */
function Donut(props: { rows: readonly AssetRow[] }) {
  const parts = createMemo(() => slices(props.rows, (r) => r.usdValue));
  return (
    <Show when={parts().length > 0}>
      <div class="mb-3 flex h-40 shrink-0 justify-center @lg:mb-0 @lg:self-start" data-pm-portfolio-donut="">
        <svg viewBox="0 0 160 160" width="160" height="160" role="img" aria-label="Allocation by asset">
          <For each={parts()}>
            {(s) => (
              <Show
                when={parts().length > 1}
                fallback={<circle cx="80" cy="80" r="57" fill="none" stroke={s.item.color} stroke-width="30"><title>{`${s.item.currency} · ${fmtUsd(s.item.usdValue)} · ${s.item.pct.toFixed(1)}%`}</title></circle>}
              >
                <path d={sectorPath(80, 80, 42, 72, s.a0, s.a1)} fill={s.item.color}>
                  <title>{`${s.item.currency} · ${fmtUsd(s.item.usdValue)} · ${s.item.pct.toFixed(1)}%`}</title>
                </path>
              </Show>
            )}
          </For>
        </svg>
      </div>
    </Show>
  );
}
