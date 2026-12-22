import { For, createMemo } from 'solid-js';
import type { NewsItem } from '@profitmaker/types/contract';
import { formatHourMinute } from '../../lib/time';
import { CoinIcon } from '../portfolio/parts';
import { byDay, siteOf, timeNote } from './model';

/** Headlines under the day they were published. `coin` is the one every headline names, so it is not repeated. */
export function Headlines(props: { items: readonly NewsItem[]; tz: string; coin: string | null }) {
  const days = createMemo(() => byDay(props.items, props.tz));
  return (
    <For each={days()} keyed={(d) => d.day}>
      {(d) => (
        <section>
          <h3 class="sticky top-0 z-[1] bg-terminal-widget px-3 py-1 text-xs text-terminal-muted">{d().day}</h3>
          <ul>
            <For each={d().items}>{(n) => <Headline item={n} tz={props.tz} coin={props.coin} />}</For>
          </ul>
        </section>
      )}
    </For>
  );
}

/** One headline: its time, the title as a link, the site it leads to and the other coins it names. */
function Headline(props: { item: NewsItem; tz: string; coin: string | null }) {
  const coins = () => props.item.coins.filter((c) => c !== props.coin).slice(0, 4);
  return (
    <li class="flex gap-3 px-3 py-1.5 hover:bg-terminal-accent/30" data-pm-headline={props.item.id}>
      <time class="w-9 shrink-0 pt-px text-xs leading-5 text-terminal-muted tabular-nums" datetime={new Date(props.item.ts_us / 1000).toISOString()} title={timeNote(props.item, props.tz)}>
        {formatHourMinute(props.item.ts_us, props.tz)}
      </time>
      <div class="min-w-0 flex-1">
        <a href={props.item.url} target="_blank" rel="noopener noreferrer" class="leading-5 break-words text-terminal-text underline-offset-2 outline-none hover:underline focus-visible:underline">
          {props.item.title}
        </a>
        <div class="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-terminal-muted">
          <span>{siteOf(props.item.url)}</span>
          <For each={coins()}>
            {(c) => (
              <span class="flex items-center gap-1">
                <CoinIcon currency={c} small />
                {c}
              </span>
            )}
          </For>
        </div>
      </div>
    </li>
  );
}
