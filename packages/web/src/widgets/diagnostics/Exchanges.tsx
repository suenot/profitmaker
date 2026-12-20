import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { Server } from 'lucide';
import type { ProviderInfo } from '@profitmaker/types/contract';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { accountFor, errorText, providerExchanges } from './lists';
import { Dropdown, InfoPanel, ListError, ListHeader, ListLoading, ListNote, MenuItem, OptionRow, VirtualList } from './parts';
import { createProviderList } from './sources';

const providerIconClass = (p: ProviderInfo) => (p.kind === 'builtin' ? 'text-terminal-text/80' : 'text-terminal-text/60');

/**
 * Exchanges diagnostic (React: ExchangesWidget, dev builds): the server's
 * providers and the exchanges the chosen one serves. A provider of any
 * exchange lists what the server serves (React: a fixed list of six).
 * A click writes the exchange into the active group.
 */
export default function Exchanges(props: WidgetEnv) {
  const providers = createProviderList(props.bus);
  const [providerId, setProviderId] = createSignal<string | null>(null);
  const [exchanges, setExchanges] = createSignal<readonly string[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  // The provider picked, else the first one (by priority).
  const provider = createMemo(() => {
    const list = providers.list() ?? [];
    return list.find((p) => p.id === providerId()) ?? list[0] ?? null;
  });

  // Each load takes a ticket; only the newest one may write state.
  let ticket = 0;
  const load = async () => {
    const p = provider();
    if (!p) return;
    const t = ++ticket;
    setLoading(true);
    setError(null);
    try {
      const server = p.capabilities.exchanges === '*' ? (await props.bus.query('market.exchanges', {})).exchanges : [];
      if (t === ticket) setExchanges(providerExchanges(p, server));
    } catch (e) {
      if (t !== ticket) return;
      setExchanges([]);
      setError(errorText(e));
    } finally {
      if (t === ticket) setLoading(false);
    }
  };
  createEffect(
    () => provider(),
    (p) => {
      if (p) void load();
    },
  );

  const select = (exchange: string) => {
    const g = props.group();
    if (g) void props.bus.groups.update(g.id, { exchange, ...accountFor(exchange, g.account, null, props.bus.accounts()) });
  };

  return (
    <div class="flex h-full flex-col space-y-4" data-pm-diagnostic="exchanges">
      <Dropdown label="Select Provider" icon={Server} text={provider()?.display_name ?? 'Select provider...'}>
        {(close) => (
          <For each={providers.list() ?? []}>
            {(p) => (
              <MenuItem
                onClick={() => {
                  setProviderId(p.id);
                  close();
                }}
              >
                <Icon icon={Server} class={providerIconClass(p)} />
                <div>
                  <div class="font-medium">{p.display_name}</div>
                  <div class="text-xs text-terminal-muted">{p.kind}</div>
                </div>
              </MenuItem>
            )}
          </For>
        )}
      </Dropdown>

      <div class="flex flex-1 flex-col">
        <ListHeader title="Available Exchanges" count={`${exchanges().length} exchanges`} />
        <Show when={!providers.error()} fallback={<ListError class="flex-1" title="Could not load providers" message={providers.error()!} onRetry={providers.reload} />}>
        <Show when={!loading() && !providers.loading()} fallback={<ListLoading text="Loading exchanges..." />}>
          <Show
            when={!error()}
            fallback={<ListError class="flex-1" title="Could not load exchanges" message={error()!} onRetry={() => void load()} />}
          >
            <Show when={exchanges().length > 0} fallback={<ListNote class="flex-1" text="No exchanges available" />}>
              <div class="flex-1 overflow-hidden rounded border border-terminal-border bg-terminal-bg">
                <VirtualList
                  class="h-full"
                  items={exchanges()}
                  rowHeight={37}
                  label="Available exchanges"
                  row={(exchange, index) => (
                    <OptionRow
                      class="border-b border-terminal-border/50"
                      selected={exchange() === props.group()?.exchange}
                      title={`Use ${exchange()} for the active group`}
                      onSelect={() => select(exchange())}
                    >
                      <div class="flex items-center justify-between">
                        <span class="text-sm text-terminal-text">{exchange()}</span>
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

      <Show when={provider()}>
        {(p) => (
          <InfoPanel
            rows={[
              ['Provider', p().display_name],
              ['Type', p().kind],
              ['Status', p().health.status],
              ['Priority', String(p().priority)],
              ['Scope', p().capabilities.exchanges === '*' ? 'All exchanges' : `${p().capabilities.exchanges.length} specific exchanges`],
            ]}
          />
        )}
      </Show>
    </div>
  );
}
