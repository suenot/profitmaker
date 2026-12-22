import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { IconNode } from 'lucide';
import type { Candle } from '@profitmaker/types/contract';
import { Icon } from '../../ui/Icon';
import type { Projection } from './engine';
import { clusterMarks, type ChartMark, type Cluster } from './marks';

/** Side of a mark, px, and the least distance between the middles of two. */
const SIZE = 18;
const GAP = 22;
/** The card stays this long after the pointer leaves, so it can be reached. */
const CLOSE_MS = 180;
const CARD = { width: 340, height: 280, margin: 6 } as const;

interface Placed<M extends ChartMark> extends Cluster<M> {
  x: number;
  y: number;
  /** The card: its left edge from the middle of the mark, its size limits. */
  cardLeft: number;
  cardWidth: number;
  cardHeight: number;
}

/**
 * Marks at the bottom of the candles' pane, over either chart engine: one per
 * candle, joined into one with a number where they would overlap. Pointing at
 * a mark, focusing or tapping it opens a card about it. Arrow keys go from
 * mark to mark.
 */
export function MarksLayer<M extends ChartMark>(props: {
  /** Newest first. */
  marks: readonly M[];
  candles: readonly Candle[];
  /** Changes whenever candles move on screen. */
  viewVersion: number;
  project: () => Projection | null;
  /** What the marks are, for assistive technology. */
  title: string;
  icon: IconNode;
  /** Rows of other marks under this one: 0 stands on the time axis. */
  row?: number;
  label: (marks: readonly M[]) => string;
  card: (marks: () => readonly M[]) => JSX.Element;
}) {
  const [placed, setPlaced] = createSignal<readonly Placed<M>[]>([]);
  const [opened, setOpened] = createSignal<string | null>(null);
  /** The mark that Tab stops at: the last one focused, else the newest. */
  const [stop, setStop] = createSignal<string | null>(null);

  /** How far this row stands above the time axis. */
  const lift = () => (props.row ?? 0) * GAP;

  let frame = 0;
  let closing: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    cancelAnimationFrame(frame);
    clearTimeout(closing);
  });

  function place(marks: readonly M[], candles: readonly Candle[], lift: number): Placed<M>[] {
    const p = marks.length > 0 ? props.project() : null;
    if (!p || !(p.step > 0)) return [];
    const cardWidth = Math.min(CARD.width, p.right - p.left - 2 * CARD.margin);
    const cardHeight = Math.min(CARD.height, p.bottom - lift - SIZE - 2 * CARD.margin);
    const out: Placed<M>[] = [];
    for (const c of clusterMarks(candles, marks, Math.ceil(GAP / p.step))) {
      const x = Math.round((p.x(c.from) + p.x(c.to)) / 2);
      if (!(x >= p.left && x <= p.right)) continue;
      const left = Math.min(Math.max(x - cardWidth / 2, p.left + CARD.margin), p.right - CARD.margin - cardWidth);
      out.push({ ...c, x, y: Math.round(p.bottom), cardLeft: left - x, cardWidth, cardHeight });
    }
    // Left to right, as they are read and tabbed.
    return out.reverse();
  }

  createEffect(
    () => ({ marks: props.marks, candles: props.candles, lift: lift(), version: props.viewVersion }),
    ({ marks, candles, lift }) => {
      // The engine lays out the new view in this frame; the marks follow in the next.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setPlaced(() => place(marks, candles, lift)));
    },
  );

  const open = (key: string) => {
    clearTimeout(closing);
    setOpened(key);
  };
  const closeSoon = () => {
    clearTimeout(closing);
    closing = setTimeout(() => setOpened(null), CLOSE_MS);
  };
  // A tap elsewhere closes the card: there is no pointer to leave it.
  createEffect(
    () => opened() !== null,
    (on) => {
      if (!on) return;
      const outside = (e: PointerEvent) => {
        if (!(e.target instanceof Element) || !e.target.closest('[data-pm-mark]')) setOpened(null);
      };
      document.addEventListener('pointerdown', outside, true);
      return () => document.removeEventListener('pointerdown', outside, true);
    },
  );

  const stopKey = () => {
    const list = placed();
    return list.some((c) => c.key === stop()) ? stop() : (list[list.length - 1]?.key ?? null);
  };

  const onKeys = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const mark = (e.target as Element).closest<HTMLElement>('[data-pm-mark]');
    const button = mark?.querySelector<HTMLElement>('button');
    if (e.key === 'Escape' && opened() !== null) {
      e.stopPropagation();
      button?.focus();
      clearTimeout(closing);
      setOpened(null);
      return;
    }
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!by || e.target !== button) return;
    e.preventDefault();
    e.stopPropagation();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-pm-mark] > button')];
    all[all.indexOf(button!) + by]?.focus();
  };

  return (
    <div class="pointer-events-none absolute inset-0 overflow-hidden" role="group" aria-label={props.title} data-pm-marks="" onKeyDown={onKeys}>
      <For each={placed()} keyed={(c) => c.key}>
        {(c) => {
          const isOpen = () => opened() === c().key;
          return (
            <div
              class={['pointer-events-auto absolute', isOpen() ? 'z-20' : 'z-[6]']}
              style={{ left: `${c().x}px`, top: `${c().y}px` }}
              data-pm-mark={c().key}
              onPointerEnter={(e) => e.pointerType === 'mouse' && open(c().key)}
              onPointerLeave={(e) => e.pointerType === 'mouse' && closeSoon()}
              onFocusIn={() => {
                setStop(c().key);
                open(c().key);
              }}
              onFocusOut={(e) => {
                if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) closeSoon();
              }}
            >
              <Show when={isOpen()}>
                {/* Ties the mark to its candle. */}
                <div class="pointer-events-none absolute left-0 border-l border-dashed border-terminal-muted/60" style={{ bottom: `${lift() + 20}px`, height: `${Math.max(0, c().y - lift() - 20)}px` }} />
              </Show>
              <button
                type="button"
                aria-label={props.label(c().marks)}
                aria-expanded={isOpen() ? 'true' : 'false'}
                tabindex={c().key === stopKey() ? 0 : -1}
                class={[
                  'absolute flex cursor-pointer items-center justify-center rounded border text-[10px] leading-none font-medium tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-brand',
                  isOpen() ? 'border-brand bg-terminal-accent text-terminal-text' : 'border-terminal-border bg-terminal-widget text-terminal-muted hover:text-terminal-text',
                ]}
                style={{ width: `${SIZE}px`, height: `${SIZE}px`, left: `${-SIZE / 2}px`, bottom: `${lift() + 2}px` }}
                onClick={() => open(c().key)}
              >
                <Show when={c().marks.length > 1} fallback={<Icon icon={props.icon} size={11} />}>
                  {c().marks.length > 99 ? '99+' : c().marks.length}
                </Show>
              </button>
              <Show when={isOpen()}>
                {/* The gap to the mark is padding, so the pointer does not leave on its way up. */}
                <div class="absolute" style={{ left: `${c().cardLeft}px`, width: `${c().cardWidth}px`, bottom: `${lift() + SIZE + 2}px`, 'padding-bottom': '6px' }}>
                  <div class="overflow-y-auto rounded-ui border border-terminal-border bg-terminal-widget pb-1.5 text-sm shadow-lg" style={{ 'max-height': `${c().cardHeight}px` }} data-pm-mark-card="">
                    {props.card(() => c().marks)}
                  </div>
                </div>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}
