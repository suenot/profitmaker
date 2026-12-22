import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, createSignal, flush } from 'solid-js';
import type { NewsItem, NewsPage } from '@profitmaker/types/contract';
import { ApiError } from '../../server/http';
import type { Bus } from '../../sync/bus';
import { NEWS_POLL_MS, createNewsFeed, type NewsFilter } from './feed';

const T0 = 1_766_000_000_000_000;
/** A headline first seen `i` seconds after T0 and published `late` seconds before that. */
const item = (i: number, late = 0): NewsItem =>
  ({ id: `n${i}`, ts_us: T0 + (i - late) * 1e6, first_seen_us: T0 + i * 1e6, source: 's', kind: 'media', lang: 'en', title: `Title ${i}`, url: 'https://example.com/a', coins: ['BTC'] }) as NewsItem;
const page = (items: NewsItem[], next: string | null = null): NewsPage => ({ items, next });

let dispose: (() => void) | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose?.();
  vi.useRealTimers();
});
const settle = async () => {
  flush();
  await vi.advanceTimersByTimeAsync(0);
  flush();
};
const nextPoll = async () => {
  await vi.advanceTimersByTimeAsync(NEWS_POLL_MS);
  flush();
};

function start(answer: (input: Record<string, unknown>) => NewsPage | Promise<NewsPage>, filter: NewsFilter | null = { coin: 'BTC' }, opts = { pageSize: 2, maxPages: 3 }) {
  const query = vi.fn(async (_name: string, input: Record<string, unknown>) => answer(input));
  const [f, setFilter] = createSignal<NewsFilter | null>(filter);
  const feed = createRoot((d) => {
    dispose = d;
    return createNewsFeed({ query } as unknown as Bus, f, opts);
  });
  return { feed, query, setFilter, inputs: () => query.mock.calls.map((c) => c[1]), ids: () => feed.view().items.map((n) => n.id) };
}

describe('news feed', () => {
  it('shows the newest page by publication time', async () => {
    // n3 was seen last but published first.
    const s = start(() => page([item(3, 100), item(2)]));
    await settle();
    expect(s.query).toHaveBeenCalledWith('news.search', { coin: 'BTC', limit: 2 });
    expect(s.ids()).toEqual(['n2', 'n3']);
    expect(s.feed.view()).toMatchObject({ status: 'ready', error: null, older: 'end' });
  });

  it('asks only for what is new and keeps the rows it has', async () => {
    let answer = page([item(2), item(1)], 'c1');
    const s = start(() => answer);
    await settle();
    const before = s.feed.view().items[0];
    answer = page([item(3), item(2)]);
    await nextPoll();
    expect(s.inputs()[1]).toEqual({ coin: 'BTC', from_us: T0 + 2e6, limit: 2 });
    expect(s.ids()).toEqual(['n3', 'n2', 'n1']);
    expect(s.feed.view().items[1]).toBe(before);
    expect(s.feed.view().older).toBe('more');
  });

  it('starts over when more than a page is new', async () => {
    const s = start((q) => ('from_us' in q ? page([item(9), item(8)], 'more') : s.query.mock.calls.length === 1 ? page([item(2), item(1)]) : page([item(9), item(8)], 'c8')));
    await settle();
    await nextPoll();
    expect(s.inputs()).toHaveLength(3);
    expect(s.ids()).toEqual(['n9', 'n8']);
    expect(s.feed.view().older).toBe('more');
  });

  it('reads older pages by the cursor, up to the limit', async () => {
    const s = start((q) => (q.after === undefined ? page([item(9), item(8)], 'a') : q.after === 'a' ? page([item(7), item(6)], 'b') : page([item(5), item(4)], 'c')));
    await settle();
    const first = s.feed.loadOlder();
    // A second call while one is on its way is the same one.
    expect(s.feed.loadOlder()).toBe(first);
    await first;
    flush();
    expect(s.ids()).toEqual(['n9', 'n8', 'n7', 'n6']);
    await s.feed.loadOlder();
    flush();
    expect(s.feed.view().older).toBe('end');
    await s.feed.loadOlder();
    expect(s.inputs()).toHaveLength(3);
  });

  it('reaches back until everything seen since a moment is here', async () => {
    const s = start((q) => (q.after === undefined ? page([item(9), item(8)], 'a') : q.after === 'a' ? page([item(7), item(6)], 'b') : page([item(5), item(4)], 'c')));
    await settle();
    await s.feed.reach(T0 + 8e6);
    expect(s.inputs()).toHaveLength(1);
    await s.feed.reach(T0 + 6.5e6);
    expect(s.inputs()).toHaveLength(2);
  });

  it('stops reaching when a page fails', async () => {
    const s = start((q) => {
      if (q.after) throw new ApiError('UPSTREAM_UNAVAILABLE', 'News is down', 502, true);
      return page([item(9), item(8)], 'a');
    });
    await settle();
    await s.feed.reach(T0);
    flush();
    expect(s.inputs()).toHaveLength(2);
    expect(s.feed.view()).toMatchObject({ status: 'ready', error: 'News is down', older: 'more' });
    expect(s.ids()).toEqual(['n9', 'n8']);
  });

  it('drops the answer for a filter that was left', async () => {
    let late: (p: NewsPage) => void = () => undefined;
    const s = start((q) => (q.coin === 'BTC' ? new Promise((r) => (late = r)) : page([item(5)])));
    await settle();
    s.setFilter({ kind: 'macro' });
    await settle();
    late(page([item(9)]));
    await settle();
    expect(s.inputs()[1]).toEqual({ kind: 'macro', limit: 2 });
    expect(s.ids()).toEqual(['n5']);
  });

  it('says so when the server has no news, and stops asking', async () => {
    const s = start(() => {
      throw new ApiError('NOT_SUPPORTED', 'no news', 501, false);
    });
    await settle();
    expect(s.feed.view().status).toBe('off');
    await nextPoll();
    expect(s.inputs()).toHaveLength(1);
  });

  it('recovers from a failed first page by itself and on request', async () => {
    let down = true;
    const s = start(() => {
      if (down) throw new ApiError('TIMEOUT', 'too slow', 504, true);
      return page([item(1)]);
    });
    await settle();
    expect(s.feed.view()).toMatchObject({ status: 'error', error: 'too slow' });
    down = false;
    s.feed.retry();
    await settle();
    expect(s.feed.view()).toMatchObject({ status: 'ready', error: null });
    expect(s.ids()).toEqual(['n1']);
  });

  it('reads nothing without a filter or after it is gone', async () => {
    const s = start(() => page([item(1)]), null);
    await settle();
    expect(s.feed.view().status).toBe('idle');
    expect(s.query).not.toHaveBeenCalled();
    s.setFilter({ coin: 'ETH' });
    await settle();
    s.setFilter(null);
    await settle();
    await nextPoll();
    expect(s.inputs()).toHaveLength(1);
    expect(s.feed.view().items).toEqual([]);
  });
});
