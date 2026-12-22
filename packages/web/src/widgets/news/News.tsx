import { For, Show, createMemo } from 'solid-js';
import { Newspaper, WifiOff } from 'lucide';
import { EmptyState } from '../../ui/EmptyState';
import { onRadioKeys } from '../../ui/controls';
import type { WidgetEnv } from '../env';
import { WidgetErrorLine } from '../parts';
import { createNewsFeed } from './feed';
import { NEWS_FEEDS, coinOf, forReaders, readNewsConfig, type NewsFeedId } from './model';
import { Headlines } from './Headlines';

/** The next page is asked for this close to the end of the list, px. */
const NEAR_END = 300;

/**
 * News: headlines naming the coin of the group's pair, or one of four general
 * feeds, each linking to its source. They come from the news warehouse through
 * the server (news.search); times are publication times in the terminal zone.
 */
export default function News(props: WidgetEnv) {
  const coin = createMemo(() => {
    const i = props.instrument();
    return i ? coinOf(i.symbol) : null;
  });
  const chosen = createMemo((): NewsFeedId => {
    const { feed } = readNewsConfig(props.widget().config);
    // Without a pair there is no coin to follow.
    return feed === 'coin' && !coin() ? 'media' : feed;
  });
  const noNews = () => props.system.runtime()?.features.news === false;
  const feed = createNewsFeed(
    props.bus,
    () => {
      if (noNews()) return null;
      const id = chosen();
      return id === 'coin' ? { coin: coin()! } : { kind: id };
    },
    { pageSize: 50, maxPages: 20, keep: forReaders },
  );
  const v = feed.view;
  const tabs = createMemo((): { id: NewsFeedId; label: string }[] => {
    const c = coin();
    return c ? [{ id: 'coin', label: c }, ...NEWS_FEEDS] : [...NEWS_FEEDS];
  });
  const pick = (id: NewsFeedId) => props.setConfig({ feed: id });

  return (
    <Show
      when={!noNews() && v().status !== 'off'}
      fallback={<EmptyState icon={WifiOff} title="News is not connected" text="This server has no news source. Whoever runs it can connect one with the NEWS_WAREHOUSE_URL setting." />}
    >
      <div class="flex h-full flex-col text-sm" data-pm-news="">
        <div role="radiogroup" aria-label="News feed" class="hide-scrollbar flex shrink-0 gap-1 overflow-x-auto border-b border-terminal-border px-2 py-1.5" onKeyDown={onRadioKeys}>
          <For each={tabs()} keyed={(t) => t.id}>
            {(t) => (
              <button
                type="button"
                role="radio"
                aria-checked={t().id === chosen() ? 'true' : 'false'}
                tabindex={t().id === chosen() ? 0 : -1}
                class={[
                  'shrink-0 rounded-ui px-2 py-1 text-xs whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand/50',
                  t().id === chosen() ? 'bg-terminal-accent font-medium text-terminal-text' : 'text-terminal-muted hover:text-terminal-text',
                ]}
                onClick={() => pick(t().id)}
              >
                {t().label}
              </button>
            )}
          </For>
        </div>

        <Show when={v().error}>
          {(message) => (
            <div class="shrink-0 space-y-2 p-2">
              <WidgetErrorLine message={message()} />
              <button type="button" class="rounded-ui border border-terminal-border px-2 py-1 text-xs text-terminal-text hover:bg-terminal-accent/60" onClick={() => feed.retry()}>
                Try again
              </button>
            </div>
          )}
        </Show>

        <Show when={v().status === 'loading'}>
          <div class="animate-pulse space-y-4 p-3" aria-label="Loading headlines">
            <For each={[80, 65, 90, 55, 75]}>{(w) => <div class="h-4 rounded bg-terminal-muted/20" style={{ width: `${w}%` }} />}</For>
          </div>
        </Show>

        <Show when={v().status === 'ready' && v().items.length === 0 && v().older === 'end'}>
          <Show
            when={chosen() === 'coin'}
            fallback={<EmptyState icon={Newspaper} title="No headlines here yet" text="New ones appear here as soon as they are seen." />}
          >
            <EmptyState
              icon={Newspaper}
              title={`No headlines about ${coin()}`}
              text="The feed recognises large coins by name. Crypto news covers the whole market."
              action={{ label: 'Show crypto news', onClick: () => pick('media') }}
            />
          </Show>
        </Show>

        <Show when={v().items.length > 0 || v().older !== 'end'}>
          <div
            class="min-h-0 flex-1 overflow-y-auto"
            onScroll={(e) => {
              const el = e.currentTarget;
              if (v().older === 'more' && !v().error && el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END) void feed.loadOlder();
            }}
          >
            <Headlines items={v().items} tz={props.prefs.state.tz} coin={chosen() === 'coin' ? coin() : null} />
            <Show when={v().older !== 'end'}>
              <button
                type="button"
                disabled={v().older === 'loading'}
                class="w-full px-3 py-2 text-left text-xs text-terminal-muted hover:text-terminal-text disabled:cursor-default"
                onClick={() => void feed.loadOlder()}
              >
                {v().older === 'loading' ? 'Loading older headlines' : 'Show older headlines'}
              </button>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}
