import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Clock, Wifi, WifiOff } from 'lucide';
import type { TimeUnit } from '../lib/time';
import { TZ_OPTIONS, type TzValue } from '../lib/tz';
import { Icon } from '../ui/Icon';

/**
 * Status bar pieces (from the MarketMaker design system, as in the React
 * client): the clock in the chosen time zone, the connection pill and the
 * time zone toggle.
 */

/** Now, ticking every intervalMs; keep it in small leaf components. */
export function createNow(intervalMs = 1000) {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), intervalMs);
  onCleanup(() => clearInterval(timer));
  return now;
}

/** 24-hour HH:MM:SS of an epoch ms in a time zone choice. */
export function timeInTz(ms: number, tz: TzValue): string {
  const option = TZ_OPTIONS.find((o) => o.value === tz) ?? TZ_OPTIONS[0];
  if (option.offset === null) return new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
  const d = new Date(ms + option.offset * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

export function tzLabel(tz: TzValue): string {
  const option = TZ_OPTIONS.find((o) => o.value === tz) ?? TZ_OPTIONS[0];
  return tz === 'local' ? 'LOC' : tz === 'utc' ? 'UTC' : `UTC${option.label}`;
}

export function StatusClock(props: { tz: TzValue }) {
  const now = createNow();
  return <span class="font-mono tabular" data-testid="status-clock">{timeInTz(now(), props.tz)}</span>;
}

export function SecondsAgo(props: { since: number }) {
  const now = createNow();
  return <>{Math.max(0, Math.round((now() - props.since) / 1000))}s ago</>;
}

export type ConnectionStatus = 'online' | 'warning' | 'offline';

const STATUS_STYLE: Record<ConnectionStatus, { color: string; bg: string; border: string }> = {
  online: { color: '#22c55e', bg: 'rgba(34,197,94,0.08)', border: 'rgba(34,197,94,0.2)' },
  warning: { color: '#f59e0b', bg: 'rgba(245,158,11,0.08)', border: 'rgba(245,158,11,0.2)' },
  offline: { color: '#ef4444', bg: 'rgba(239,68,68,0.08)', border: 'rgba(239,68,68,0.2)' },
};

export function ConnectionIndicator(props: { status: ConnectionStatus; onlineLabel?: string; warningLabel?: string; offlineLabel?: string; details?: JSX.Element }) {
  const [hover, setHover] = createSignal(false);
  const s = () => STATUS_STYLE[props.status];
  const label = () =>
    props.status === 'online' ? (props.onlineLabel ?? 'Connected') : props.status === 'warning' ? (props.warningLabel ?? 'Degraded') : (props.offlineLabel ?? 'Offline');
  return (
    <div class="relative" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} data-testid="connection-indicator" data-status={props.status}>
      <Show when={props.details && hover()}>
        <div class="absolute bottom-full right-0 z-50 pb-2">
          <div class="whitespace-nowrap rounded-lg border px-3 py-2 font-mono text-xs shadow-xl backdrop-blur-md" style={{ background: 'rgba(24,24,23,0.95)', 'border-color': 'rgba(255,255,255,0.1)', color: '#ece8e1' }}>
            <div class="mb-1.5 border-b border-white/10 pb-1.5 font-semibold" style={{ color: s().color }}>
              {label()}
            </div>
            {props.details}
          </div>
        </div>
      </Show>
      <div
        class="flex cursor-default items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium shadow-lg backdrop-blur-sm transition-all"
        style={{ background: s().bg, 'border-color': s().border, color: s().color }}
        title={label()}
      >
        <Icon icon={props.status === 'offline' ? WifiOff : Wifi} size={12} />
      </div>
    </div>
  );
}

const CYCLE: TzValue[] = ['utc', 'local', 'utc+3'];

function colorFor(tz: TzValue) {
  if (tz === 'utc') return { bg: 'rgba(59,130,246,0.08)', border: 'rgba(59,130,246,0.2)', color: '#3b82f6' };
  if (tz === 'local') return { bg: 'rgba(168,85,247,0.08)', border: 'rgba(168,85,247,0.2)', color: '#a855f7' };
  return { bg: 'rgba(34,197,94,0.08)', border: 'rgba(34,197,94,0.2)', color: '#22c55e' };
}

/**
 * Left click cycles UTC, local, UTC+3; hover (or right click) opens every zone
 * and the unit times are shown in.
 */
export function TimezoneToggle(props: { value: TzValue; onChange: (tz: TzValue) => void; unit: TimeUnit; onUnit: (unit: TimeUnit) => void; expandOnHover?: boolean }) {
  const [open, setOpen] = createSignal(false);
  const c = () => colorFor(props.value);
  const cycle = () => props.onChange(CYCLE[(CYCLE.indexOf(props.value) + 1) % CYCLE.length]!);
  return (
    <div class="relative" onMouseEnter={() => props.expandOnHover && setOpen(true)} onMouseLeave={() => props.expandOnHover && setOpen(false)}>
      <Show when={open()}>
        <div class="absolute bottom-full right-0 z-50 pb-2">
          <div class="min-w-[120px] rounded-lg border shadow-xl backdrop-blur-md" style={{ background: 'rgba(24,24,23,0.95)', 'border-color': 'rgba(255,255,255,0.1)' }}>
            <div class="max-h-[280px] overflow-y-auto py-1" role="listbox" aria-label="Time zone">
              <For each={TZ_OPTIONS}>
                {(opt) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={props.value === opt.value ? 'true' : 'false'}
                    class={`flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-xs transition-colors hover:bg-white/5 ${props.value === opt.value ? 'text-blue-400' : 'text-gray-400'}`}
                    onClick={() => {
                      props.onChange(opt.value);
                      setOpen(false);
                    }}
                  >
                    <Show when={props.value === opt.value} fallback={<span class="ml-3" />}>
                      <span class="text-blue-400">•</span>
                    </Show>
                    <span>{opt.value === 'local' ? 'Local' : opt.value === 'utc' ? 'UTC' : `UTC${opt.label}`}</span>
                  </button>
                )}
              </For>
            </div>
            <div class="flex items-center gap-1 border-t border-white/10 px-3 py-1.5 text-xs text-gray-400" role="group" aria-label="Unit of time" title="Trade times and durations: microseconds or milliseconds">
              <span class="mr-auto whitespace-nowrap pr-2">Times in</span>
              <For each={['us', 'ms'] as const}>
                {(unit) => (
                  <button
                    type="button"
                    aria-pressed={props.unit === unit ? 'true' : 'false'}
                    class={`rounded px-1.5 py-0.5 font-mono transition-colors hover:bg-white/5 ${props.unit === unit ? 'bg-white/10 text-blue-400' : ''}`}
                    onClick={() => props.onUnit(unit)}
                  >
                    {unit === 'us' ? 'µs' : 'ms'}
                  </button>
                )}
              </For>
            </div>
          </div>
        </div>
      </Show>
      <button
        type="button"
        data-testid="tz-toggle"
        class="flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium shadow-lg backdrop-blur-sm transition-all hover:scale-105"
        style={{ background: c().bg, 'border-color': c().border, color: c().color }}
        title={props.expandOnHover ? 'Click to cycle (UTC → Local → UTC+3) · hover for all timezones and µs or ms' : 'Click to cycle (UTC → Local → UTC+3) · Right-click for all timezones and µs or ms'}
        onClick={cycle}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <Icon icon={Clock} size={12} />
        <span class="font-mono">{tzLabel(props.value)}</span>
      </button>
    </div>
  );
}
