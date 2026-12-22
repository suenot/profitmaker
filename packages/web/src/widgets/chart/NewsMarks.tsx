import { Show, createEffect, createMemo, createSignal } from 'solid-js';
import { Newspaper } from 'lucide';
import type { Candle, NewsItem } from '@profitmaker/types/contract';
import { formatDay, formatHourMinute } from '../../lib/time';
import type { WidgetEnv } from '../env';
import { createNewsFeed } from '../news/feed';
import { coinOf, forReaders } from '../news/model';
import { Headlines } from '../news/Headlines';
import type { Projection, ReadView } from './engine';
import { MarksLayer } from './MarksLayer';

/** The view has to rest this long before older headlines are read for it. */
const REST_MS = 400;
/** A card shows this many headlines; a zoom in splits the mark. */
const CARD_MAX = 40;

/** Headlines naming the coin of the pair, marked at the candle they were published in. */
export function NewsMarks(props: {
  env: WidgetEnv;
  candles: readonly Candle[];
  viewVersion: number;
  view: ReadView;
  project: () => Projection | null;
}) {
  const coin = createMemo(() => {
    const i = props.env.instrument();
    return i ? coinOf(i.symbol) : null;
  });
  const feed = createNewsFeed(
    props.env.bus,
    () => {
      const c = coin();
      return c && props.env.system.runtime()?.features.news !== false ? { coin: c } : null;
    },
    { pageSize: 500, maxPages: 4, keep: forReaders },
  );
  const tz = () => props.env.prefs.state.tz;

  // The first candle on screen, once the view rests: headlines are read back to it.
  const [start, setStart] = createSignal<number | null>(null);
  createEffect(
    () => props.viewVersion,
    () => {
      const t = setTimeout(() => setStart(props.view()?.[0] ?? null), REST_MS);
      return () => clearTimeout(t);
    },
  );
  createEffect(
    () => ({ from: start(), ready: feed.view().status === 'ready', coin: coin() }),
    ({ from, ready }) => {
      if (ready && from !== null) void feed.reach(from * 1000);
    },
  );

  const label = (marks: readonly NewsItem[]) => {
    const at = marks[0]!.ts_us;
    return `${marks.length === 1 ? 'Headline' : `${marks.length} headlines, the latest`} at ${formatHourMinute(at, tz())}, ${formatDay(at, tz())}`;
  };

  return (
    <>
      <MarksLayer
        marks={feed.view().items}
        candles={props.candles}
        viewVersion={props.viewVersion}
        project={props.project}
        title={`News about ${coin() ?? 'the coin'}`}
        icon={Newspaper}
        label={label}
        card={(marks) => (
          <>
            <Headlines items={marks().slice(0, CARD_MAX)} tz={tz()} coin={coin()} />
            <Show when={marks().length > CARD_MAX}>
              <p class="px-3 pt-1 text-xs text-terminal-muted">{marks().length - CARD_MAX} more. Zoom in to see them.</p>
            </Show>
          </>
        )}
      />
      <Show when={feed.view().status === 'error'}>
        <div class="absolute top-2 left-1/2 z-[6] flex -translate-x-1/2 items-center gap-2 rounded-ui border border-terminal-border bg-terminal-widget px-2 py-1 text-xs text-terminal-muted" role="status">
          News did not load
          <button type="button" class="text-terminal-text underline underline-offset-2" onClick={() => feed.retry()}>
            Try again
          </button>
        </div>
      </Show>
    </>
  );
}
