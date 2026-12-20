import { For, Show, createMemo } from 'solid-js';
import type { Market } from '@profitmaker/types/contract';
import { accountLabel } from '../../windows/instruments';
import type { WidgetEnv } from '../env';
import { accountFor, exchangeMarkets, marketNote } from './lists';
import { InfoPanel, ListError, ListHeader, ListLoading, ListNote, OptionRow } from './parts';
import { AccountDropdown, ExchangeDropdown } from './pickers';
import { createAccountChoice, createProviderList } from './sources';

/**
 * Markets diagnostic (React: MarketsWidget, dev builds): the markets of an
 * exchange, from the capabilities of the server's providers that serve it.
 * A click writes the market (and its exchange) into the active group.
 */
export default function Markets(props: WidgetEnv) {
  const choice = createAccountChoice(props.bus);
  const providers = createProviderList(props.bus);
  const markets = createMemo(() => {
    const ex = choice.exchange();
    const list = providers.list();
    return ex && list ? exchangeMarkets(list, ex) : [];
  });

  const select = (market: Market) => {
    const g = props.group();
    const ex = choice.exchange();
    if (g) void props.bus.groups.update(g.id, { market, ...(ex ? { exchange: ex, ...accountFor(ex, g.account, null, choice.accounts()) } : {}) });
  };

  return (
    <div class="flex h-full flex-col space-y-4" data-pm-diagnostic="markets">
      <AccountDropdown choice={choice} />
      <ExchangeDropdown choice={choice} />

      <div class="flex-1">
        <ListHeader title="Available Markets" count={`${markets().length} markets`} />
        <Show
          when={choice.exchange()}
          fallback={
            <Show when={!choice.accountId() && choice.exchangesError()} fallback={<ListNote text="Please select an exchange to view markets" />}>
              <ListError title="Could not load exchanges" message={choice.exchangesError()!} onRetry={choice.reloadExchanges} />
            </Show>
          }
        >
          {(ex) => (
            <Show when={!providers.loading()} fallback={<ListLoading text="Loading markets..." />}>
              <Show
                when={!providers.error()}
                fallback={<ListError title={`Could not load markets for ${ex()}`} message={providers.error()!} onRetry={providers.reload} />}
              >
                <div class="max-h-80 overflow-y-auto rounded border border-terminal-border bg-terminal-bg">
                  <Show when={markets().length > 0} fallback={<div class="p-4 text-center text-sm text-terminal-muted">No markets available for {ex()}</div>}>
                    <div class="divide-y divide-terminal-border/50" role="listbox" aria-label="Available markets">
                      <For each={markets()}>
                        {(m, i) => (
                          <OptionRow
                            selected={props.group()?.market === m && props.group()?.exchange === ex()}
                            title={`Use ${ex()} ${m} for the active group`}
                            onSelect={() => select(m)}
                          >
                            <div class="flex items-center justify-between">
                              <div>
                                <span class="text-sm font-medium text-terminal-text">{m}</span>
                                <div class="text-xs text-terminal-muted">{marketNote(m)}</div>
                              </div>
                              <span class="text-xs text-terminal-muted">#{i() + 1}</span>
                            </div>
                          </OptionRow>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              </Show>
            </Show>
          )}
        </Show>
      </div>

      <InfoPanel
        rows={[
          ['Account', choice.account() ? accountLabel(choice.account()!) : 'None selected'],
          ['Exchange', choice.exchange() ?? 'None selected'],
          ['Markets Count', String(markets().length)],
          !!choice.account() && ['Account Exchange', choice.account()!.exchange],
        ]}
      />
    </div>
  );
}
