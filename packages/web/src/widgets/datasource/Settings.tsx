import { For, Show, createMemo, createSignal, createUniqueId, onCleanup } from 'solid-js';
import type { ProviderInfo } from '@profitmaker/types/contract';
import type { FetchSettings } from '../../state/connection';
import { Segmented, onRadioKeys } from '../../ui/controls';
import { createProviderList } from '../diagnostics/sources';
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

/** Providers are read again this often (seconds): their health changes on its own. */
const PROVIDERS_EVERY_S = 30;

const HEALTH_NOTE = { ok: '', degraded: 'Some requests fail now.', down: 'Not answering now.' } as const;

const sentence = new Intl.ListFormat('en', { type: 'conjunction' });

/** "bybit and gate, spot": where the provider has data. */
function coverage(p: ProviderInfo): string {
  const { exchanges, markets } = p.capabilities;
  const where = exchanges === '*' ? 'Every exchange' : exchanges.length > 4 ? `${exchanges.length} exchanges` : sentence.format(exchanges);
  return markets.length ? `${where}, ${sentence.format(markets)}` : where;
}

const streams = (p: ProviderInfo) => Object.values(p.capabilities.data).some((d) => d?.stream);

/**
 * Data Provider Settings: how this page gets market data from its server (the
 * stream, with REST polling when it fails, or REST polling only), the provider
 * live data comes from (the server's pick, or a named one), the polling
 * intervals, and the subscriptions open now.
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
  const providers = createProviderList(props.bus);
  let seconds = 0;
  const timer = setInterval(() => {
    setTick((t) => t + 1);
    if (++seconds % PROVIDERS_EVERY_S === 0) providers.reload();
  }, 1000);
  onCleanup(() => clearInterval(timer));
  const stats = createMemo(() => (tick(), props.data.stats()));
  // A failed read keeps the last list.
  const known = createMemo<readonly ProviderInfo[]>((last) => providers.list() ?? last ?? []);
  const nameOf = (id: string) => known().find((p) => p.id === id)?.display_name ?? id;
  const choices = createMemo(() => {
    const live = known().filter(streams);
    const chosen = fetch().provider;
    // One provider is no choice, unless it is to be left for the automatic pick.
    if (live.length < 2 && chosen === null) return [];
    return [
      { id: null as string | null, name: 'Automatic', about: 'The server picks the best provider that works and switches when one fails.' },
      ...live.map((p) => ({ id: p.id as string | null, name: p.display_name, about: [`${coverage(p)}.`, HEALTH_NOTE[p.health.status]].filter(Boolean).join(' ') })),
      ...(chosen !== null && known().length > 0 && !live.some((p) => p.id === chosen) ? [{ id: chosen as string | null, name: chosen, about: 'This server does not have it, so the pick is automatic.' }] : []),
    ];
  });
  const served = () => (fetch().provider !== null && known().some((p) => p.id === fetch().provider) ? nameOf(fetch().provider!) : null);
  const uid = createUniqueId();

  return (
    <div class="flex h-full min-h-0 flex-col gap-4 overflow-y-auto text-xs text-terminal-text" data-pm-data-settings="" data-pm-differs="data-provider-settings">
      <section class="space-y-2">
        <h3 class="text-sm font-medium">Data fetching method</h3>
        <Segmented label="Data fetching method" value={fetch().method} options={METHODS} onChange={(m) => c.setFetch({ method: m })} />
        <p class="text-terminal-muted">
          {fetch().method === 'websocket'
            ? 'Live updates over the server stream; a feed the stream cannot carry is polled at the intervals below.'
            : 'Every feed is polled over REST at the intervals below.'}
        </p>
      </section>
      <Show when={fetch().method === 'websocket' && choices().length > 0}>
        <section class="space-y-2">
          <h3 class="text-sm font-medium" id={`${uid}-title`}>
            Live data provider
          </h3>
          <div role="radiogroup" aria-labelledby={`${uid}-title`} class="overflow-hidden rounded-ui border border-terminal-border" onKeyDown={onRadioKeys}>
            <For each={choices()} keyed={(o) => o.id ?? ''}>
              {(o, i) => {
                const on = () => o().id === fetch().provider;
                return (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on() ? 'true' : 'false'}
                    aria-label={o().name}
                    aria-describedby={`${uid}-${i()}`}
                    tabindex={on() ? 0 : -1}
                    class={`flex w-full items-start gap-2 border-b border-terminal-border/50 px-2.5 py-2 text-left transition-colors last:border-b-0 ${on() ? 'bg-terminal-accent/60' : 'hover:bg-terminal-accent/30'}`}
                    data-pm-live-provider={o().id ?? 'auto'}
                    onClick={() => c.setFetch({ provider: o().id })}
                  >
                    <span class={`mt-px h-3.5 w-3.5 shrink-0 rounded-full border ${on() ? 'border-4 border-brand' : 'border-terminal-muted'}`} />
                    <span class="min-w-0">
                      <span class="block font-medium">{o().name}</span>
                      <span class="block text-terminal-muted" id={`${uid}-${i()}`}>
                        {o().about}
                      </span>
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
          <Show when={served()}>
            {(name) => (
              <p class="text-terminal-muted" data-pm-live-provider-note="">
                What {name()} does not carry stays automatic. If {name()} stops, its widgets wait for it and do not switch.
              </p>
            )}
          </Show>
        </section>
      </Show>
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
      <section class="flex min-h-32 flex-1 flex-col gap-2">
        <h3 class="text-sm font-medium">
          Active subscriptions <span class="text-terminal-muted">({stats().length})</span>
        </h3>
        <div class="min-h-0 flex-1 overflow-auto rounded border border-terminal-border/50">
          <Show when={stats().length > 0} fallback={<p class="p-2 text-terminal-muted">No market data is open in this page.</p>}>
            <For each={stats()}>
              {(s) => (
                <div class="flex items-center gap-2 border-b border-terminal-border/30 px-2 py-1" data-pm-subscription={s.key}>
                  <span class="min-w-0 flex-1 truncate">{s.key}</span>
                  <span class="text-terminal-muted">{s.topic ? (s.provider ? nameOf(s.provider) : 'stream') : 'REST'}</span>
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
