import { For, createMemo, createSignal, onCleanup } from 'solid-js';
import type { WidgetEnv } from '../env';

/**
 * Data Provider Debug (dev builds): every data subscription of this page with
 * its references and state, the stream, and a reconnect.
 */
export default function DataDebugBody(props: WidgetEnv) {
  const s = props.system.stream;
  const [tick, setTick] = createSignal(0);
  const timer = setInterval(() => setTick((t) => t + 1), 1000);
  onCleanup(() => clearInterval(timer));
  const stats = createMemo(() => (tick(), props.data.stats()));
  return (
    <div class="flex h-full min-h-0 flex-col gap-3 font-mono text-[11px] text-terminal-text" data-pm-data-debug="">
      <div class="flex items-center gap-3">
        <span>
          stream: <b>{s.state()}</b> · connection {s.connectionId() ?? '—'} · failures {s.failures()}
        </span>
        <button type="button" class="rounded border border-terminal-border px-2 py-0.5 hover:bg-terminal-accent/40" onClick={() => s.reconnect()}>
          Reconnect stream
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-auto">
        <div class="sticky top-0 flex gap-2 border-b border-terminal-border bg-terminal-widget py-1 text-terminal-muted">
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
    </div>
  );
}
