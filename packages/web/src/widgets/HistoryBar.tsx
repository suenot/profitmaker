import { For, Show } from 'solid-js';
import type { HistoryTimeline } from '../data/history';
import { formatClock } from '../lib/time';
import type { TzValue } from '../lib/tz';

/**
 * Compact history scrubber bar for Order Book and Trades: shows the range of
 * recorded moments, marks stream gaps along the track, displays the selected
 * time with a "History" badge, and returns to Live on click.
 */
export function HistoryBar(props: {
  timeline: HistoryTimeline | null;
  cursor: number | null;
  tz: TzValue;
  unit: 'us' | 'ms';
  onSelect: (ts_us: number | null) => void;
  onStep: (dir: -1 | 1) => void;
}) {
  const span = () => {
    const tl = props.timeline;
    return tl ? Math.max(0, tl.end_us - tl.start_us) : 0;
  };
  const hasRange = () => props.timeline !== null && span() > 0;
  const value = () => {
    const tl = props.timeline;
    if (!tl) return 0;
    const c = props.cursor;
    if (c === null) return tl.end_us;
    return Math.max(tl.start_us, Math.min(tl.end_us, c));
  };
  const timeText = () => {
    const ts = props.cursor ?? props.timeline?.end_us;
    if (ts === undefined) return '';
    return formatClock(ts, { tz: props.tz, precision: 'ms', unit: props.unit });
  };
  const gapBands = () => {
    const tl = props.timeline;
    const s = span();
    if (!tl || s <= 0) return [];
    return tl.gaps
      .map((g) => {
        const left = Math.max(0, Math.min(100, ((g.from_us - tl.start_us) / s) * 100));
        const right = Math.max(left, Math.min(100, ((g.to_us - tl.start_us) / s) * 100));
        return { left, width: Math.max(1.5, right - left) };
      })
      .filter((b) => b.left <= 100);
  };

  return (
    <Show when={props.timeline !== null || props.cursor !== null}>
      <div
        class="flex h-7 shrink-0 items-center gap-2 border-t border-terminal-border bg-terminal-widget/60 px-2 font-mono text-[11px] text-terminal-muted"
        data-pm-history-bar=""
      >
        <Show
          when={props.cursor !== null}
          fallback={
            <span class="flex shrink-0 items-center gap-1 text-terminal-positive" data-pm-history-live-mark="">
              <span class="h-1.5 w-1.5 rounded-full bg-terminal-positive" />
              Live
            </span>
          }
        >
          <span
            class="shrink-0 rounded bg-brand px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-ink"
            data-pm-history-badge=""
          >
            History
          </span>
        </Show>
        <div class="relative flex min-w-0 flex-1 items-center">
          <div class="pointer-events-none absolute inset-x-0 h-1 overflow-hidden rounded-full bg-terminal-border">
            <For each={gapBands()}>
              {(b) => (
                <div
                  data-pm-history-gap=""
                  class="absolute inset-y-0 bg-terminal-negative/70"
                  style={{ left: `${b.left}%`, width: `${b.width}%` }}
                  title="Gap in recorded stream"
                />
              )}
            </For>
          </div>
          <input
            type="range"
            aria-label="History time"
            data-pm-history-slider=""
            disabled={!hasRange()}
            min={props.timeline?.start_us ?? 0}
            max={props.timeline?.end_us ?? 1}
            step={1}
            value={value()}
            class="relative h-4 w-full cursor-pointer appearance-none bg-transparent accent-brand disabled:cursor-default disabled:opacity-40"
            onInput={(e) => {
              const tl = props.timeline;
              if (!tl) return;
              const next = Math.trunc(Number(e.currentTarget.value));
              if (!Number.isFinite(next) || next >= tl.end_us) props.onSelect(null);
              else props.onSelect(next);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                e.stopPropagation();
                props.onStep(-1);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                e.stopPropagation();
                props.onStep(1);
              }
            }}
          />
        </div>
        <span class="shrink-0 tabular-nums text-terminal-text" data-pm-history-time="">
          {timeText()}
        </span>
        <Show when={props.cursor !== null}>
          <button
            type="button"
            data-pm-history-live=""
            class="shrink-0 rounded border border-terminal-border bg-terminal-bg px-1.5 py-0.5 text-[10px] font-medium text-terminal-text hover:bg-terminal-accent"
            onClick={() => props.onSelect(null)}
          >
            Live
          </button>
        </Show>
      </div>
    </Show>
  );
}
