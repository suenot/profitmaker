import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { Portal } from '@solidjs/web';
import { Search, X } from 'lucide';
import type { ExchangeAccount, Group, Widget } from '@profitmaker/types/contract';
import type { Bus } from '../sync/bus';
import { Icon } from '../ui/Icon';
import { SandboxMark } from '../ui/SandboxMark';
import { isTransparentGroup } from './frames';
import {
  MARKETS,
  buildInstruments,
  exchangesToLoad,
  groupInstrument,
  instrumentKey,
  instrumentPatch,
  searchInstruments,
  type Instrument,
  type MarketCatalog,
} from './instruments';

// Catalogs live for the page: an exchange's symbols are asked for once. An
// empty answer is not kept, so a provider that failed is asked again later.
let exchangeList: Promise<string[]> | null = null;
const catalogs = new Map<string, Promise<MarketCatalog>>();

function loadExchanges(bus: Bus): Promise<string[]> {
  exchangeList ??= bus.query('market.exchanges', {}).then(
    (r) => r.exchanges,
    () => {
      exchangeList = null;
      return [];
    },
  );
  return exchangeList;
}

function loadCatalog(bus: Bus, exchange: string): Promise<MarketCatalog> {
  let p = catalogs.get(exchange);
  if (!p) {
    p = Promise.all(
      MARKETS.map((market) =>
        bus.query('market.symbols', { exchange, market }).then(
          (r) => [market, [...new Set(r.symbols)]] as const,
          () => [market, [] as string[]] as const,
        ),
      ),
    ).then((entries) => {
      const catalog: MarketCatalog = Object.fromEntries(entries.filter(([, s]) => s.length > 0));
      if (Object.keys(catalog).length === 0) catalogs.delete(exchange);
      return catalog;
    });
    catalogs.set(exchange, p);
  }
  return p;
}

/** Forgets the loaded catalogs (tests, a server switch). */
export function resetInstrumentCatalogs(): void {
  exchangeList = null;
  catalogs.clear();
}

/**
 * The instrument picker of a widget header: search over account, exchange, market and pair; the choice goes
 * to the group the widget follows, which is the shared transparent one for a
 * widget without a color. Arrow keys move the highlight, Enter picks it,
 * Escape closes. It and the group menu lie above a maximized widget (z-index
 * 10001, @profitmaker/wm-core).
 */
export function InstrumentPicker(props: {
  widget: Widget;
  group: Group | undefined;
  anchor: DOMRect;
  accounts: () => readonly ExchangeAccount[];
  bus: Bus;
  onClose: () => void;
}) {
  const [query, setQuery] = createSignal('');
  const [highlight, setHighlight] = createSignal(0);
  const [exchanges, setExchanges] = createSignal<readonly string[]>([]);
  const [loaded, setLoaded] = createSignal<Readonly<Record<string, MarketCatalog>>>({});
  const [pending, setPending] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let alive = true;
  onCleanup(() => (alive = false));

  void loadExchanges(props.bus).then((list) => alive && setExchanges(list));

  const wanted = createMemo(() => exchangesToLoad({ accounts: props.accounts(), exchanges: exchanges(), groupExchange: props.group?.exchange, query: query() }));
  createEffect(
    () => wanted(),
    (ids) => {
      const missing = ids.filter((id) => !(id in loaded()));
      if (!missing.length) return;
      setPending((n) => n + 1);
      void Promise.all(missing.map(async (id) => [id, await loadCatalog(props.bus, id)] as const)).then((entries) => {
        if (!alive) return;
        setLoaded((cur) => ({ ...cur, ...Object.fromEntries(entries) }));
        setPending((n) => n - 1);
      });
    },
  );

  const current = createMemo(() => groupInstrument(props.group, props.accounts()));
  const all = createMemo(() => buildInstruments(props.accounts(), loaded()));
  const found = createMemo(() => searchInstruments(all(), query(), current()));

  const choose = (i: Instrument | null) => {
    const g = props.group;
    if (g) {
      const next = instrumentPatch(i);
      if (next.account !== g.account || next.exchange !== g.exchange || next.market !== g.market || next.trading_pair !== g.trading_pair) void props.bus.groups.update(g.id, next);
    }
    props.onClose();
  };

  const isCurrent = (i: Instrument) => current() !== null && instrumentKey(i) === instrumentKey(current()!);
  const onKey = (e: KeyboardEvent) => {
    const rows = found().rows;
    if (e.key === 'ArrowDown' && rows.length) {
      e.preventDefault();
      setHighlight((h) => Math.min(rows.length - 1, h + 1));
    } else if (e.key === 'ArrowUp' && rows.length) {
      e.preventDefault();
      setHighlight((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter' && rows[highlight()]) {
      e.preventDefault();
      choose(rows[highlight()]!);
    } else if (e.key === 'Escape') {
      props.onClose();
    }
  };

  return (
    <Portal>
      <div class="fixed inset-0 z-[10004]" onClick={() => props.onClose()} onContextMenu={(e) => e.preventDefault()} />
      <div
        data-pm-instrument-menu=""
        class="fixed z-[10005] w-[500px] rounded-md border border-terminal-border bg-terminal-widget shadow-lg"
        style={{ left: `${props.anchor.left}px`, top: `${props.anchor.bottom + window.scrollY + 4}px` }}
      >
        <div class="p-3">
          <div class="relative mb-3">
            <Icon icon={Search} class="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-terminal-muted" />
            <input
              ref={(el) => {
                input = el;
                setTimeout(() => input?.focus(), 0);
              }}
              data-pm-instrument-search=""
              type="text"
              value={query()}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setHighlight(0);
              }}
              onKeyDown={onKey}
              placeholder="Search account | exchange | market | pair..."
              class="w-full rounded border border-terminal-border bg-terminal-bg py-2 pr-10 pl-10 text-sm focus:border-terminal-accent focus:outline-none"
            />
            <Show when={query()}>
              <button
                type="button"
                class="absolute top-1/2 right-3 -translate-y-1/2 rounded p-1 transition-colors hover:bg-terminal-accent/20"
                aria-label="Clear the search"
                onClick={() => {
                  setQuery('');
                  setHighlight(0);
                  input?.focus();
                }}
              >
                <Icon icon={X} size={12} class="text-terminal-muted hover:text-terminal-text" />
              </button>
            </Show>
          </div>

          <Show
            when={found().rows.length > 0}
            fallback={<div class="py-4 text-center text-sm text-terminal-muted">{pending() > 0 ? 'Loading instruments...' : 'No instruments found'}</div>}
          >
            <div class="max-h-80 overflow-hidden">
              <div class="h-72 overflow-auto" style={{ contain: 'strict' }}>
                <For each={found().rows}>
                  {(i, index) => (
                    <div
                      data-pm-instrument-row={instrumentKey(i)}
                      onClick={() => choose(i)}
                      class={[
                        'cursor-pointer px-3 py-3',
                        isCurrent(i) ? 'border-l-2 border-l-green-400 bg-terminal-accent/30 pl-2' : index() === highlight() ? 'bg-terminal-accent/20' : 'hover:bg-terminal-accent/10',
                      ]}
                    >
                      <div class="grid grid-cols-1 gap-1 text-xs">
                        <Show when={isCurrent(i)}>
                          <div class="mb-1 flex items-center justify-between text-xs font-medium text-green-400">
                            <span>✓ Current Selection</span>
                            <button
                              type="button"
                              class="ml-2 rounded-sm p-1 text-terminal-muted transition-colors hover:bg-terminal-widget/50 hover:text-terminal-negative"
                              title="Clear selection"
                              onClick={(e) => {
                                e.stopPropagation();
                                choose(null);
                              }}
                            >
                              <Icon icon={X} size={14} />
                            </button>
                          </div>
                        </Show>
                        <div class="flex items-center gap-1.5 font-medium text-terminal-text">
                          <span><span class="text-terminal-muted">Account:</span> {i.accountLabel}</span>
                          <Show when={i.sandbox}>
                            <SandboxMark />
                          </Show>
                        </div>
                        <div class="text-terminal-text">
                          <span class="text-terminal-muted">Exchange:</span> {i.exchange}
                        </div>
                        <div class="text-terminal-text">
                          <span class="text-terminal-muted">Market:</span> {i.market}
                        </div>
                        <div class="text-terminal-text">
                          <span class="text-terminal-muted">Pair:</span> {i.pair}
                        </div>
                      </div>
                    </div>
                  )}
                </For>
              </div>
              <div class="border-t border-terminal-border/50 bg-terminal-bg/50 px-3 py-2">
                <div class="text-center text-xs text-terminal-muted">
                  Showing <span class="font-medium text-slate-600 dark:text-slate-300">{found().rows.length}</span> of{' '}
                  <span class="font-medium text-slate-600 dark:text-slate-300">{found().total}</span> instruments
                </div>
              </div>
            </div>
          </Show>

          <Show when={!props.widget.group_id || isTransparentGroup(props.group)}>
            <div class="mt-3 border-t border-terminal-border pt-3 text-xs text-terminal-muted">Changes every widget without a group color. To choose for this one alone, give it a color first.</div>
          </Show>
        </div>
      </div>
    </Portal>
  );
}
