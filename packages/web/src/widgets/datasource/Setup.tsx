import { For, Show, createEffect, createSignal } from 'solid-js';
import type { Providers } from '@profitmaker/types/contract';
import { RefreshCw } from 'lucide';
import { formatClock, formatDay } from '../../lib/time';
import { ConnectionForm } from '../../shell/BackendGate';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';

const HEALTH = { ok: 'text-terminal-positive', degraded: 'text-amber-500', down: 'text-terminal-negative' } as const;

/**
 * Data Provider Setup: the server this page uses (its address, version,
 * contract and stream), changing it with a tested address and token, and the
 * providers the server picks from (providers.list): kind, priority, what they
 * serve and their health. Providers are the server's: added by its config or
 * as modules, never per browser.
 */
export default function DataSetupBody(props: WidgetEnv) {
  const s = props.system;
  const [changing, setChanging] = createSignal(false);
  const [version, setVersion] = createSignal(0);
  const [providers, setProviders] = createSignal<Providers | null>(null);
  const [providersError, setProvidersError] = createSignal<string | null>(null);
  createEffect(
    () => version(),
    () => {
      let live = true;
      setProvidersError(null);
      void props.bus.query('providers.list', {}).then(
        (r) => live && setProviders(r),
        (err: unknown) => live && setProvidersError(err instanceof Error ? err.message : String(err)),
      );
      return () => {
        live = false;
      };
    },
  );
  const tz = () => props.prefs.state.tz;
  const when = (us: number | null) => (us ? `${formatDay(us, tz())} ${formatClock(us, { tz: tz(), precision: 's' })}` : '—');

  return (
    <div class="flex h-full min-h-0 flex-col gap-4 overflow-auto text-xs text-terminal-text" data-pm-data-setup="" data-pm-differs="data-provider-setup">
      <section class="space-y-2">
        <h3 class="text-sm font-medium">Server</h3>
        <div class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <span class="text-terminal-muted">Address</span>
          <span class="truncate" data-pm-server-url="">{s.connection.serverUrl()}</span>
          <span class="text-terminal-muted">Version</span>
          <span>{s.runtime() ? `${s.runtime()!.version} · contract ${s.runtime()!.contract.version} · ${s.runtime()!.mode}${s.runtime()!.demo ? ' · demo' : ''}` : '—'}</span>
          <span class="text-terminal-muted">Stream</span>
          <span>
            {s.stream.state()}
            {s.stream.failures() ? ` · ${s.stream.failures()} failed attempts` : ''}
          </span>
        </div>
        <Show
          when={changing()}
          fallback={
            <button type="button" class="rounded border border-terminal-border px-2 py-1 hover:bg-terminal-accent/40" onClick={() => setChanging(true)}>
              Change server…
            </button>
          }
        >
          <div class="rounded-md border border-terminal-border p-3">
            <ConnectionForm connection={s.connection} saveLabel="Save & reload" onConnected={() => location.reload()} />
            <button type="button" class="mt-2 text-terminal-muted hover:text-terminal-text" onClick={() => setChanging(false)}>
              Cancel
            </button>
          </div>
        </Show>
      </section>
      <section class="space-y-2">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-medium">Providers</h3>
          <button type="button" class="rounded p-1 hover:bg-terminal-accent/40" aria-label="Refresh providers" onClick={() => setVersion((v) => v + 1)}>
            <Icon icon={RefreshCw} size={14} class="text-terminal-muted" />
          </button>
        </div>
        <p class="text-terminal-muted">The server picks the provider of each request by priority and skips one that is down until it may retry. Data Provider Settings can name the one for live data.</p>
        <Show when={!providersError()} fallback={<p class="text-red-500">Could not read the providers: {providersError()}</p>}>
          <For each={providers()?.providers ?? []}>
            {(pr) => (
              <div class="rounded-md border border-terminal-border/60 p-2" data-pm-provider={pr.id}>
                <div class="flex items-center justify-between">
                  <span class="font-medium">
                    {pr.display_name} <span class="text-terminal-muted">({pr.id})</span>
                  </span>
                  <span class={HEALTH[pr.health.status]}>{pr.health.status}</span>
                </div>
                <div class="mt-1 text-terminal-muted">
                  {pr.kind} · priority {pr.priority} · {pr.capabilities.exchanges === '*' ? 'every exchange' : `${pr.capabilities.exchanges.length} exchanges`} · {pr.capabilities.markets.join(', ')}
                  {pr.capabilities.trading ? ' · trading' : ''}
                </div>
                <Show when={pr.health.last_error}>
                  <div class="mt-1 text-amber-500">
                    Last error {when(pr.health.last_error_ts_us)}: {pr.health.last_error}
                    {pr.health.retry_at_ts_us ? ` · retry at ${when(pr.health.retry_at_ts_us)}` : ''}
                  </div>
                </Show>
              </div>
            )}
          </For>
        </Show>
      </section>
    </div>
  );
}
