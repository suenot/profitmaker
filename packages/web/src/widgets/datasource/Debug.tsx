import { For, Show, createMemo, createSignal, onCleanup } from 'solid-js';
import { formatClock, formatDurationUs, type TimeUnit } from '../../lib/time';
import { failed, matching, outcomeOf, requestLog } from '../../server/requestLog';
import { Segmented } from '../../ui/controls';
import type { WidgetEnv } from '../env';

const UNITS = [
  { id: 'us', label: 'µs' },
  { id: 'ms', label: 'ms' },
] as const satisfies readonly { id: TimeUnit; label: string }[];

const HEAD = 'sticky top-0 flex gap-2 border-b border-terminal-border bg-terminal-widget py-1 text-terminal-muted';
const BUTTON = 'rounded border border-terminal-border px-2 py-0.5 hover:bg-terminal-accent/40';

/**
 * Data Provider Debug (dev builds): the stream with a reconnect, every data
 * subscription of this page with its references and state, and the last
 * requests to the server with what came back and how long it took.
 */
export default function DataDebugBody(props: WidgetEnv) {
  const s = props.system.stream;
  const [tick, setTick] = createSignal(0);
  const look = () => setTick((t) => t + 1);
  const timer = setInterval(look, 1000);
  onCleanup(() => clearInterval(timer));
  const stats = createMemo(() => (tick(), props.data.stats()));

  const [filter, setFilter] = createSignal('');
  const requests = createMemo(() => (tick(), requestLog.entries()));
  const shown = createMemo(() => [...matching(requests(), filter())].reverse());
  const failures = createMemo(() => requests().filter(failed).length);
  const count = () => {
    const all = requests().length;
    const some = filter().trim() ? `${shown().length} of ${all}` : String(all);
    return failures() > 0 ? `${some}, ${failures()} failed` : some;
  };

  return (
    <div class="flex h-full min-h-0 flex-col gap-3 font-mono text-[11px] text-terminal-text" data-pm-data-debug="">
      <div class="flex items-center gap-3">
        <span>
          stream: <b>{s.state()}</b> · connection {s.connectionId() ?? '—'} · failures {s.failures()}
        </span>
        <button type="button" class={BUTTON} onClick={() => s.reconnect()}>
          Reconnect stream
        </button>
      </div>
      <div class="max-h-[40%] shrink-0 overflow-auto" data-pm-debug-subscriptions="">
        <div class={HEAD}>
          <span class="flex-1">key</span>
          <span class="w-56">topic</span>
          <span class="w-20">status</span>
          <span class="w-10 text-right">refs</span>
        </div>
        <For each={stats()}>
          {(x) => (
            <div class="flex gap-2 border-b border-terminal-border/20 py-0.5">
              <span class="min-w-0 flex-1 truncate">{x.key}</span>
              <span class="w-56 truncate text-terminal-muted">{x.topic ?? 'REST'}</span>
              <span class="w-20">{x.status}</span>
              <span class="w-10 text-right">{x.refs}</span>
            </div>
          )}
        </For>
      </div>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          requests to the server: <b data-pm-debug-request-count="">{count()}</b>
        </span>
        <input
          type="text"
          aria-label="Filter requests"
          placeholder="Filter by method, path or status"
          value={filter()}
          onInput={(e) => setFilter(e.currentTarget.value)}
          class="min-w-32 flex-1 rounded border border-terminal-border bg-terminal-bg px-2 py-0.5 placeholder:text-terminal-muted"
        />
        <Segmented label="Unit of time" value={props.prefs.state.time_unit} options={UNITS} onChange={(unit) => props.prefs.set('time_unit', unit)} />
        <button
          type="button"
          class={BUTTON}
          onClick={() => {
            requestLog.clear();
            look();
          }}
        >
          Clear requests
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-auto" data-pm-debug-requests="">
        <div class={HEAD}>
          <span class="w-24">time</span>
          <span class="w-12">method</span>
          <span class="w-20">status</span>
          <span class="w-24 text-right">duration</span>
          <span class="flex-1">path</span>
        </div>
        <For
          each={shown()}
          fallback={<div class="py-2 text-terminal-muted">{requests().length === 0 ? 'No requests yet.' : 'No request matches the filter.'}</div>}
        >
          {(e) => (
            <div class="flex gap-2 border-b border-terminal-border/20 py-0.5" data-pm-debug-request={String(e.id)}>
              <span class="w-24 text-terminal-muted">{formatClock(e.started_us, { tz: props.prefs.state.tz, precision: 'ms' })}</span>
              <span class="w-12">{e.method}</span>
              <span class={['w-20', { 'text-terminal-negative': failed(e), 'text-terminal-muted': e.duration_us === null || e.error === 'cancelled' }]}>{outcomeOf(e)}</span>
              <span class="w-24 text-right tabular-nums">
                <Show when={e.duration_us !== null} fallback="—">
                  {formatDurationUs(e.duration_us!, props.prefs.state.time_unit)}
                </Show>
              </span>
              <span class="min-w-0 flex-1 truncate" title={e.path}>
                {e.path}
              </span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
