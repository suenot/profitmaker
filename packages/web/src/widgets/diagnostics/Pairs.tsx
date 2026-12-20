import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { Search, TrendingUp } from 'lucide';
import type { Market } from '@profitmaker/types/contract';
import { Icon } from '../../ui/Icon';
import { accountLabel } from '../../windows/instruments';
import type { WidgetEnv } from '../env';
import { accountFor, errorText, exchangeMarkets, filterPairs, pairNote } from './lists';
import { Dropdown, InfoPanel, ListError, ListHeader, ListLoading, ListNote, MenuItem, OptionRow, VirtualList } from './parts';
import { AccountDropdown, ExchangeDropdown } from './pickers';
import { createAccountChoice, createProviderList } from './sources';

/**
 * Pairs diagnostic (React: PairsWidget, dev builds): the symbols of an
 * exchange market from the server, filtered by a search. A click writes the
 * whole instrument (and the account, when one is picked) into the active
 * group. Only the newest load may write the list, so a slow answer for a
 * market left behind cannot replace the current one.
 */
export default function Pairs(props: WidgetEnv) {
  const choice = createAccountChoice(props.bus);
  const providers = createProviderList(props.bus);
  const [market, setMarket] = createSignal<Market | null>(null);
  const [pairs, setPairs] = createSignal<readonly string[]>([]);
  const [query, setQuery] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const markets = createMemo(() => {
    const ex = choice.exchange();
    const list = providers.list();
    return ex && list ? exchangeMarkets(list, ex) : [];
  });
  // The first market of the exchange until one is picked, and again when the
  // exchange (or the account bringing one) does not offer the picked market.
  createEffect(
    () => ({ list: markets(), m: market() }),
    ({ list, m }) => {
      if (list[0] && (!m || !list.includes(m))) setMarket(list[0]);
    },
  );

  let ticket = 0;
  const load = async () => {
    const ex = choice.exchange();
    const m = market();
    if (!ex || !m) return;
    const t = ++ticket;
    setLoading(true);
    setError(null);
    try {
      const r = await props.bus.query('market.symbols', { exchange: ex, market: m });
      if (t === ticket) setPairs(r.symbols);
    } catch (e) {
      if (t !== ticket) return;
      setPairs([]);
      setError(errorText(e));
    } finally {
      if (t === ticket) setLoading(false);
    }
  };
  createEffect(
    () => [choice.exchange(), market()] as const,
    ([ex, m]) => {
      if (ex && m) void load();
    },
  );

  const filtered = createMemo(() => filterPairs(pairs(), query()));
  const selectedPair = () => {
    const g = props.group();
    return g && g.exchange === choice.exchange() && g.market === market() ? (g.trading_pair ?? undefined) : undefined;
  };
  const select = (pair: string) => {
    const g = props.group();
    const ex = choice.exchange();
    const m = market();
    if (!g || !ex || !m) return;
    void props.bus.groups.update(g.id, { exchange: ex, market: m, trading_pair: pair, ...accountFor(ex, g.account, choice.account(), choice.accounts()) });
  };
  const searchId = 'pm-pairs-search-' + Math.random().toString(36).slice(2, 8);

  return (
    <div class="flex h-full flex-col space-y-4" data-pm-diagnostic="pairs">
      <AccountDropdown choice={choice} />
      <ExchangeDropdown choice={choice} onPick={() => setMarket(null)} />
      <Dropdown label="Select Market" icon={TrendingUp} text={market() ?? 'Select market...'} disabled={!choice.exchange()}>
        {(close) => (
          <For each={markets()}>
            {(m) => (
              <MenuItem
                onClick={() => {
                  setMarket(m);
                  close();
                }}
              >
                <Icon icon={TrendingUp} class="text-terminal-text/70" />
                <span>{m}</span>
              </MenuItem>
            )}
          </For>
        )}
      </Dropdown>

      <div>
        <label for={searchId} class="mb-2 block text-sm font-medium text-terminal-text">
          Search Pairs
        </label>
        <div class="relative">
          <Icon icon={Search} class="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-terminal-muted" />
          <input
            id={searchId}
            type="text"
            placeholder="Filter pairs (e.g., BTC, ETH, USDT)..."
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            class="w-full rounded border border-terminal-border bg-terminal-bg py-2 pl-10 pr-3 text-sm focus:border-terminal-accent focus:outline-none"
          />
        </div>
      </div>

      <div class="flex-1">
        <ListHeader title="Trading Pairs" count={`${filtered().length} of ${pairs().length} pairs`} />
        <Show
          when={choice.exchange() && market()}
          fallback={
            <Show
              when={choice.exchange() && providers.error()}
              fallback={
                <Show when={!choice.exchange() && !choice.accountId() && choice.exchangesError()} fallback={<ListNote text="Please select exchange and market to view pairs" />}>
                  <ListError title="Could not load exchanges" message={choice.exchangesError()!} onRetry={choice.reloadExchanges} />
                </Show>
              }
            >
              <ListError title={`Could not load markets for ${choice.exchange()}`} message={providers.error()!} onRetry={providers.reload} />
            </Show>
          }
        >
          <Show when={!loading()} fallback={<ListLoading text="Loading pairs..." />}>
            <Show
              when={!error()}
              fallback={<ListError title={`Could not load pairs for ${choice.exchange()}/${market()}`} message={error()!} onRetry={() => void load()} />}
            >
              <Show
                when={filtered().length > 0}
                fallback={
                  <div class="max-h-80 rounded border border-terminal-border bg-terminal-bg">
                    <div class="p-4 text-center text-sm text-terminal-muted">
                      {query() ? `No pairs found for "${query()}"` : `No pairs available for ${choice.exchange()}/${market()}`}
                    </div>
                  </div>
                }
              >
                <div class="max-h-80 overflow-hidden rounded border border-terminal-border bg-terminal-bg">
                  <VirtualList
                    class="h-80"
                    items={filtered()}
                    rowHeight={53}
                    label="Trading pairs"
                    row={(pair, index) => (
                      <OptionRow
                        class="border-b border-terminal-border/50"
                        selected={pair() === selectedPair()}
                        title={`Use ${choice.exchange()} ${market()} ${pair()} for the active group`}
                        onSelect={() => select(pair())}
                      >
                        <div class="flex items-center justify-between">
                          <div>
                            <span class="text-sm font-medium text-terminal-text">{pair()}</span>
                            <div class="text-xs text-terminal-muted">{pairNote(pair())}</div>
                          </div>
                          <span class="text-xs text-terminal-muted">#{index + 1}</span>
                        </div>
                      </OptionRow>
                    )}
                  />
                </div>
              </Show>
            </Show>
          </Show>
        </Show>
      </div>

      <InfoPanel
        rows={[
          ['Account', choice.account() ? accountLabel(choice.account()!) : 'None selected'],
          ['Exchange', choice.exchange() ?? 'None selected'],
          ['Market', market() ?? 'None selected'],
          ['Total Pairs', String(pairs().length)],
          ['Filtered Pairs', String(filtered().length)],
          !!query() && ['Search', `"${query()}"`],
        ]}
      />
    </div>
  );
}
