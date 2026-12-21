import { For, Show, createMemo, createSignal, onCleanup } from 'solid-js';
import type { FetchSettings } from '../../state/connection';
import { Segmented } from '../../ui/controls';
import type { WidgetEnv } from '../env';

const METHODS = [
  { id: 'websocket', label: 'Stream (live)' },
  { id: 'rest', label: 'REST (polling)' },
] as const;

const INTERVALS: { key: keyof FetchSettings['rest_intervals_ms']; label: string }[] = [
  { key: 'trades', label: 'Trades' },
  { key: 'candles', label: 'Candles' },
  { key: 'orderbook', label: 'Order book' },
  { key: 'balance', label: 'Balances' },
];

/**
 * Data Provider Settings: how this page gets market data from its server (the
 * stream, with REST polling when it fails, or REST polling only), the polling
 * intervals, and the subscriptions open now. The server picks the providers.
 */
export default function DataSettingsBody(props: WidgetEnv) {
  const c = props.system.connection;
  const fetch = () => c.state.fetch;
  const [drafts, setDrafts] = createSignal<Partial<Record<keyof FetchSettings['rest_intervals_ms'], string>>>({});
  const changed = createMemo(() => INTERVALS.some((i) => drafts()[i.key] !== undefined && Number(drafts()[i.key]) !== fetch().rest_intervals_ms[i.key]));
  const apply = () => {
    const next: Partial<FetchSettings['rest_intervals_ms']> = {};
    for (const i of INTERVALS) {
      const n = Number(drafts()[i.key]);
      if (drafts()[i.key] !== undefined && Number.isFinite(n) && n > 0) next[i.key] = Math.round(n);
    }
    c.setFetch({ rest_intervals_ms: next });
    setDrafts({});
  };
  // The subscriptions change without a signal: read them every second.
  const [tick, setTick] = createSignal(0);
  const timer = setInterval(() => setTick((t) => t + 1), 1000);
  onCleanup(() => clearInterval(timer));
  const stats = createMemo(() => (tick(), props.data.stats()));

  return (
    <div class="flex h-full min-h-0 flex-col gap-4 text-xs text-terminal-text" data-pm-data-settings="" data-pm-differs="data-provider-settings">
      <section class="space-y-2">
        <h3 class="text-sm font-medium">Data fetching method</h3>
        <Segmented label="Data fetching method" value={fetch().method} options={METHODS} onChange={(m) => c.setFetch({ method: m })} />
        <p class="text-terminal-muted">
          {fetch().method === 'websocket'
            ? 'Live updates over the server stream; a feed the stream cannot carry is polled at the intervals below.'
            : 'Every feed is polled over REST at the intervals below.'}
        </p>
      </section>
      <section class="space-y-2">
        <h3 class="text-sm font-medium">REST intervals (ms)</h3>
        <div class="grid grid-cols-4 gap-2">
          <For each={INTERVALS}>
            {(i) => (
              <label class="flex flex-col gap-1">
                <span class="text-terminal-muted">{i.label}</span>
                <input
                  aria-label={`${i.label} interval`}
                  inputmode="numeric"
                  class="h-8 rounded border border-terminal-border bg-terminal-widget px-2 tabular-nums"
                  value={drafts()[i.key] ?? String(fetch().rest_intervals_ms[i.key])}
                  onInput={(e) => setDrafts((d) => ({ ...d, [i.key]: e.currentTarget.value }))}
                />
              </label>
            )}
          </For>
        </div>
        <button type="button" class="rounded-ui bg-brand px-3 py-1.5 text-brand-ink disabled:opacity-50" disabled={!changed()} onClick={apply}>
          Apply
        </button>
      </section>
      <section class="flex min-h-0 flex-1 flex-col gap-2">
        <h3 class="text-sm font-medium">
          Active subscriptions <span class="text-terminal-muted">({stats().length})</span>
        </h3>
        <div class="min-h-0 flex-1 overflow-auto rounded border border-terminal-border/50">
          <Show when={stats().length > 0} fallback={<p class="p-2 text-terminal-muted">No market data is open in this page.</p>}>
            <For each={stats()}>
              {(s) => (
                <div class="flex items-center gap-2 border-b border-terminal-border/30 px-2 py-1" data-pm-subscription={s.key}>
                  <span class="min-w-0 flex-1 truncate">{s.key}</span>
                  <span class="text-terminal-muted">{s.topic ? 'stream' : 'REST'}</span>
                  <span class="w-16 text-right">{s.status}</span>
                  <span class="w-10 text-right text-terminal-muted">×{s.refs}</span>
                </div>
              )}
            </For>
          </Show>
        </div>
      </section>
    </div>
  );
}
