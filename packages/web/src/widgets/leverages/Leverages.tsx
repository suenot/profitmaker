import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { LoaderCircle, RefreshCw, Search, User } from 'lucide';
import type { LeverageMarket, LeverageResult, LeverageSetting } from '@profitmaker/types/contract';
import { Segmented } from '../../ui/controls';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { NoAccounts } from '../NoAccounts';
import { canTrade } from '../tradingdata/data';
import { AccountSelect } from '../transfer/Transfer';
import { READ_CHUNK, SHOWN_ROWS, WRITE_CHUNK, chunk, distribution, filterMarkets, leverageText, parseLeverage, pickMissing, summarize } from './model';

const TYPES = [
  { id: 'swap', label: 'Perpetual' },
  { id: 'future', label: 'Dated futures' },
] as const;
type MarketType = (typeof TYPES)[number]['id'];

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The published bounds: 1–125×, up to 125×, from 1×, or —. */
function rangeText(m: LeverageMarket): string {
  const lo = m.min_leverage;
  const hi = m.max_leverage;
  if (lo !== null && hi !== null) return `${lo}–${hi}×`;
  if (hi !== null) return `up to ${hi}×`;
  if (lo !== null) return `from ${lo}×`;
  return '—';
}

/**
 * Leverages: the leverage bounds of every derivatives pair of an account,
 * the leverage set for the pairs on screen, and setting it for one pair or for
 * all shown (a number or each pair's max) through `account.setLeverage`
 * (contract 1.6.0), in chunks of 20 with progress and a Stop.
 */
export default function LeveragesBody(props: WidgetEnv) {
  const p = props.portfolio;
  const cfg = () => props.widget().config ?? {};
  const accountId = createMemo(() => {
    const saved = cfg().accountId;
    const list = p.accounts();
    return (typeof saved === 'string' && list.some((a) => a.id === saved) ? saved : list.find(canTrade)?.id ?? list[0]?.id) ?? '';
  });
  const account = () => p.accounts().find((a) => a.id === accountId());
  const marketType = (): MarketType => (cfg().marketType === 'future' ? 'future' : 'swap');
  const [markets, setMarkets] = createSignal<LeverageMarket[] | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [current, setCurrent] = createSignal<ReadonlyMap<string, LeverageSetting>>(new Map());
  const [asked, setAsked] = createSignal<ReadonlySet<string>>(new Set());
  const [search, setSearch] = createSignal('');
  const [reload, setReload] = createSignal(0);

  /** Bumped on every new account, market type or reload: a late answer of a load before is dropped. */
  let gen = 0;
  createEffect(
    () => [account(), marketType(), reload()] as const,
    ([a, type]) => {
      gen += 1;
      const mine = gen;
      setMarkets(null);
      setError(null);
      setCurrent(new Map());
      setAsked(new Set<string>());
      // A confirmation was for the pairs of the load before.
      setPending(null);
      if (!a) return;
      void props.bus.query('account.leverageMarkets', { account_id: a.id, exchange: a.exchange, market_type: type }).then(
        (r) => mine === gen && setMarkets(r.markets),
        (err: unknown) => mine === gen && setError(message(err)),
      );
    },
  );
  /** Reads the leverage of some pairs (in chunks) into the table, unless a new load came since. */
  const readSettings = (symbols: readonly string[], refresh = false) => {
    const a = account();
    if (!a || symbols.length === 0) return;
    const mine = gen;
    for (const part of chunk(symbols, READ_CHUNK)) {
      void props.bus.query('account.leverages', { account_id: a.id, exchange: a.exchange, symbols: part, ...(refresh ? { refresh: true } : {}) }).then(
        (r) => mine === gen && setCurrent((m) => new Map([...m, ...r.leverages.map((l) => [l.symbol, l] as const)])),
        () => undefined,
      );
    }
  };
  const filtered = createMemo(() => filterMarkets(markets() ?? [], search()));
  const shown = createMemo(() => filtered().slice(0, SHOWN_ROWS));
  // The leverage of every pair on screen, read in chunks of 50 as they show.
  createEffect(
    () => shown().map((m) => m.symbol).join(','),
    () => {
      const missing = pickMissing(shown().map((m) => m.symbol), new Set(current().keys()), asked(), SHOWN_ROWS);
      if (missing.length === 0) return;
      setAsked((s) => new Set([...s, ...missing]));
      readSettings(missing);
    },
  );

  const writable = () => !!account() && canTrade(account()!);
  const [rowValues, setRowValues] = createSignal<Record<string, string>>({});
  const [bulkText, setBulkText] = createSignal('10');
  const [pending, setPending] = createSignal<{ target: number | 'max'; symbols: string[]; gen: number } | null>(null);
  const [progress, setProgress] = createSignal<{ done: number; total: number } | null>(null);
  const [results, setResults] = createSignal<LeverageResult[]>([]);
  let stop = false;

  async function run(target: number | 'max', symbols: string[]) {
    const a = account();
    if (!a || progress() || !canTrade(a)) return;
    const mine = gen;
    stop = false;
    setPending(null);
    setResults([]);
    setProgress({ done: 0, total: symbols.length });
    const out: LeverageResult[] = [];
    try {
      for (const part of chunk(symbols, WRITE_CHUNK)) {
        if (stop || mine !== gen) break;
        try {
          const r = await props.bus.query('account.setLeverage', { account_id: a.id, exchange: a.exchange, symbols: part, leverage: target });
          out.push(...r.results);
        } catch (err) {
          out.push(...part.map((symbol) => ({ symbol, leverage: typeof target === 'number' ? target : 0, success: false, unchanged: false, message: message(err) })));
        }
        setResults([...out]);
        setProgress({ done: out.length, total: symbols.length });
      }
    } finally {
      setProgress(null);
      // Read the written pairs again, unless the table now shows another account or market type.
      if (mine === gen) {
        const done = new Set(out.map((r) => r.symbol));
        setCurrent((m) => new Map([...m].filter(([s]) => !done.has(s))));
        setAsked((s) => new Set([...s, ...done]));
        readSettings([...done], true);
      }
    }
  }
  const summary = createMemo(() => summarize(results()));

  return (
    <Show when={p.signedIn()} fallback={<EmptyState icon={User} title="Not signed in" text="Sign in to view leverages" />}>
      <Show when={p.accounts().length > 0} fallback={<NoAccounts system={props.system} text="Add an exchange account to inspect leverage settings" />}>
        <div class="@container flex h-full min-h-0 flex-col gap-2 text-xs text-terminal-text" data-pm-leverages="">
          <div class="flex items-end gap-2">
            <div class="flex-1">
              <AccountSelect accounts={p.accounts()} value={accountId()} onChange={(id) => props.setConfig({ accountId: id })} />
            </div>
            <div class="w-52">
              <Segmented label="Market type" value={marketType()} options={TYPES} onChange={(id) => props.setConfig({ marketType: id })} />
            </div>
          </div>
          <div class="flex items-center gap-2">
            <label class="relative flex-1">
              <span class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2">
                <Icon icon={Search} size={14} class="text-terminal-muted" />
              </span>
              <input
                aria-label="Search pairs"
                class="h-8 w-full rounded-md border border-terminal-border bg-terminal-accent/30 pl-7 pr-2"
                placeholder="Search pairs…"
                value={search()}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
            </label>
            <button type="button" class="rounded p-1.5 hover:bg-terminal-accent/40" aria-label="Refresh leverages" onClick={() => setReload((x) => x + 1)}>
              <Icon icon={RefreshCw} size={14} class="text-terminal-muted" />
            </button>
          </div>

          <Show when={markets()?.length}>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-terminal-muted" data-pm-leverage-summary="">
              <span>
                {markets()!.length} pairs · {current().size} with a known leverage
              </span>
              <For each={distribution(current().values())}>
                {(b) => (
                  <span class="flex items-center gap-1">
                    <span class="h-2 w-2 rounded-full" style={{ 'background-color': b.color }} />
                    {b.label}: <span class="text-terminal-text">{b.count}</span>
                  </span>
                )}
              </For>
            </div>
          </Show>
          <Show when={writable() && markets()?.length}>
            <div class="flex flex-wrap items-center gap-2" data-pm-leverage-bulk="">
              <input
                aria-label="Leverage for all shown"
                inputmode="decimal"
                class="h-7 w-16 rounded border border-terminal-border bg-terminal-widget px-2 tabular-nums"
                value={bulkText()}
                onInput={(e) => setBulkText(e.currentTarget.value)}
              />
              <button
                type="button"
                class="rounded border border-terminal-border px-2 py-1 hover:bg-terminal-accent/40 disabled:opacity-50"
                disabled={!!progress() || parseLeverage(bulkText()) === null || filtered().length === 0}
                onClick={() => setPending({ target: parseLeverage(bulkText())!, symbols: shown().map((m) => m.symbol), gen })}
              >
                Set all shown
              </button>
              <button
                type="button"
                class="rounded border border-terminal-border px-2 py-1 hover:bg-terminal-accent/40 disabled:opacity-50"
                disabled={!!progress() || filtered().length === 0}
                onClick={() => setPending({ target: 'max', symbols: shown().map((m) => m.symbol), gen })}
              >
                Set shown to max
              </button>
              <Show when={progress()}>
                {(pr) => (
                  <>
                    <span class="text-terminal-muted">
                      Setting: {pr().done}/{pr().total}
                    </span>
                    <div class="h-1.5 w-24 overflow-hidden rounded-full bg-terminal-border/40">
                      <div class="h-full bg-brand" style={{ width: `${pr().total ? (pr().done / pr().total) * 100 : 0}%` }} />
                    </div>
                    <button type="button" class="rounded px-2 py-1 text-terminal-negative hover:bg-terminal-negative/15" onClick={() => (stop = true)}>
                      Stop
                    </button>
                  </>
                )}
              </Show>
            </div>
          </Show>
          <Show when={pending()}>
            {(pd) => (
              <div class="flex items-center justify-between rounded-md border border-terminal-border bg-terminal-accent/20 p-2" data-pm-leverage-confirm="">
                <span>
                  Set {pd().symbols.length} pair{pd().symbols.length === 1 ? '' : 's'} to {pd().target === 'max' ? 'their max' : `${pd().target}×`} on {account()?.label || account()?.exchange}?
                </span>
                <span class="flex gap-2">
                  <button type="button" class="rounded px-2 py-1 hover:bg-terminal-accent/40" onClick={() => setPending(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="rounded-ui bg-brand px-2 py-1 text-brand-ink disabled:opacity-50"
                    disabled={pd().gen !== gen || !writable()}
                    onClick={() => {
                      if (pd().gen === gen) void run(pd().target, pd().symbols);
                    }}
                  >
                    Apply
                  </button>
                </span>
              </div>
            )}
          </Show>
          <Show when={!progress() && results().length > 0}>
            <p class={summary().failed.length ? 'text-amber-500' : 'text-terminal-positive'} data-pm-leverage-results="">
              {summary().set} set, {summary().unchanged} already there{summary().failed.length ? `, ${summary().failed.length} failed: ${summary().failed.slice(0, 3).map((f) => `${f.symbol} (${f.message})`).join('; ')}` : ''}
            </p>
          </Show>
          <Show when={account() && !writable()}>
            <p class="text-amber-500">This account can only read: setting leverage needs trade access.</p>
          </Show>

          <Show
            when={markets()}
            fallback={
              <div class="flex flex-1 items-center justify-center text-terminal-muted">
                <Show when={error()} fallback={<><Icon icon={LoaderCircle} size={14} class="mr-2 animate-spin" />Loading markets…</>}>
                  <span class="text-red-500">{error()}</span>
                </Show>
              </div>
            }
          >
            <div class="min-h-0 flex-1 overflow-auto">
              <div class="sticky top-0 flex items-center border-b border-terminal-border bg-terminal-widget px-2 py-2 font-medium text-terminal-muted">
                <div class="min-w-0 flex-[1.6]">Pair</div>
                <div class="min-w-0 flex-1 text-right">Leverage</div>
                <div class="hidden w-20 text-right @md:block">Range</div>
                <div class="hidden w-20 text-right @md:block">Margin</div>
                <Show when={writable()}>
                  <div class="w-32 text-right">Set</div>
                </Show>
              </div>
              <For each={shown()}>
                {(m) => {
                  const setting = () => current().get(m.symbol);
                  const text = () => rowValues()[m.symbol] ?? '';
                  return (
                    <div class="flex items-center border-b border-terminal-border/30 px-2 py-1.5 hover:bg-terminal-accent/10" data-pm-leverage-row={m.symbol}>
                      {/* A narrow widget has no room for two columns: range and margin go under the pair. */}
                      <div class="min-w-0 flex-[1.6]">
                        <div class="truncate" title={m.symbol}>{m.symbol}</div>
                        <div class="truncate text-[10px] tabular-nums text-terminal-muted @md:hidden">{rangeText(m)} {setting()?.margin_mode ?? ''}</div>
                      </div>
                      <div class="min-w-0 flex-1 text-right tabular-nums">{leverageText(setting()) ?? (asked().has(m.symbol) ? '—' : '…')}</div>
                      <div class="hidden w-20 text-right tabular-nums text-terminal-muted @md:block">{rangeText(m)}</div>
                      <div class="hidden w-20 text-right text-terminal-muted @md:block">{setting()?.margin_mode ?? '—'}</div>
                      <Show when={writable()}>
                        <div class="flex w-32 justify-end gap-1">
                          <input
                            aria-label={`Leverage for ${m.symbol}`}
                            inputmode="decimal"
                            class="h-6 w-14 rounded border border-terminal-border bg-terminal-widget px-1 text-right tabular-nums"
                            placeholder={m.max_leverage === null ? '' : String(Math.min(10, m.max_leverage))}
                            value={text()}
                            onInput={(e) => setRowValues((v) => ({ ...v, [m.symbol]: e.currentTarget.value }))}
                          />
                          <button
                            type="button"
                            class="rounded border border-terminal-border px-2 hover:bg-terminal-accent/40 disabled:opacity-50"
                            disabled={!!progress() || parseLeverage(text()) === null}
                            onClick={() => void run(parseLeverage(text())!, [m.symbol])}
                          >
                            Set
                          </button>
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
              <Show when={filtered().length > shown().length}>
                <p class="p-2 text-center text-terminal-muted">
                  {shown().length} of {filtered().length} pairs shown: search to narrow
                </p>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </Show>
  );
}
