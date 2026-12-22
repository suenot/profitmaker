import { createEffect, createMemo, createSignal } from 'solid-js';
import type { NewsItem } from '@profitmaker/types/contract';
import { ApiError } from '../../server/http';
import type { Bus } from '../../sync/bus';

/** New headlines are asked for this often; the server keeps an answer for half of it. */
export const NEWS_POLL_MS = 60_000;

/** What a feed holds: headlines naming a coin, or one kind of source. */
export interface NewsFilter {
  coin?: string | undefined;
  kind?: string | undefined;
}

interface FeedView {
  /** Newest first, by publication time. */
  items: readonly NewsItem[];
  /** idle: no filter. off: the server has no news source. error: nothing could be read yet. */
  status: 'idle' | 'loading' | 'ready' | 'off' | 'error';
  /** Why the last read failed; headlines read before it stay. */
  error: string | null;
  older: 'more' | 'loading' | 'end';
}

const IDLE: FeedView = { items: [], status: 'idle', error: null, older: 'end' };

export interface NewsFeed {
  view: () => FeedView;
  /** Reads one more page of older headlines. */
  loadOlder: () => Promise<void>;
  /** Reads older pages until everything first seen since `us` is here, or the feed is full. */
  reach: (us: number) => Promise<void>;
  /** Tries again now, after an error. */
  retry: () => void;
}

const byTime = (a: NewsItem, b: NewsItem) => b.ts_us - a.ts_us || b.first_seen_us - a.first_seen_us || (a.id < b.id ? 1 : -1);

/**
 * Headlines of one filter, kept up to date: the newest page first, then what
 * was first seen since, then older pages on request. The server orders pages
 * by the time it first saw a headline; readers get them by publication time.
 * Create it inside a component: it reads while the filter is not null and
 * stops with its owner.
 */
export function createNewsFeed(
  bus: Bus,
  filter: () => NewsFilter | null,
  opts: { pageSize: number; maxPages: number; keep?: (n: NewsItem) => boolean },
): NewsFeed {
  const max = opts.pageSize * opts.maxPages;
  const [view, setView] = createSignal<FeedView>(IDLE);
  let now: FeedView = IDLE;
  const put = (patch: Partial<FeedView>) => {
    now = { ...now, ...patch };
    setView(() => now);
  };

  // One run per filter: an answer for a filter that has been left is dropped.
  let run = 0;
  let active: NewsFilter | null = null;
  let known = new Map<string, NewsItem>();
  let newestSeen = 0;
  let oldestSeen = Infinity;
  let next: string | null = null;
  let pages = 0;
  let older: Promise<void> | null = null;

  /** Adds a page; a headline already here keeps its object, so its row is not drawn again. */
  const add = (page: readonly NewsItem[]) => {
    let grew = false;
    for (const n of page) {
      newestSeen = Math.max(newestSeen, n.first_seen_us);
      if (known.has(n.id) || opts.keep?.(n) === false) continue;
      known.set(n.id, n);
      grew = true;
    }
    if (!grew) return now.items;
    let items = [...known.values()].sort(byTime);
    if (items.length > max) {
      items = items.slice(0, max);
      known = new Map(items.map((n) => [n.id, n]));
      next = null;
    }
    return items;
  };
  const olderState = () => (next === null ? 'end' : 'more');

  const failed = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'NOT_SUPPORTED') return put({ ...IDLE, status: 'off' });
    put({ error: e instanceof Error ? e.message : String(e), status: now.status === 'ready' ? 'ready' : 'error' });
  };

  const first = async (id: number) => {
    try {
      const page = await bus.query('news.search', { ...active, limit: opts.pageSize });
      if (id !== run) return;
      known = new Map();
      next = page.next;
      pages = 1;
      oldestSeen = page.items.at(-1)?.first_seen_us ?? 0;
      put({ items: add(page.items), status: 'ready', error: null, older: olderState() });
    } catch (e) {
      if (id === run) failed(e);
    }
  };

  const poll = async (id: number) => {
    if (now.status === 'off') return;
    // Nothing read yet, or nothing there yet: the whole first page.
    if (newestSeen === 0) return first(id);
    try {
      const page = await bus.query('news.search', { ...active, from_us: newestSeen, limit: opts.pageSize });
      if (id !== run) return;
      // More than a page is new (the computer slept): start over instead of leaving a gap.
      if (page.next !== null) return await first(id);
      put({ items: add(page.items), status: 'ready', error: null, older: now.older === 'loading' ? 'loading' : olderState() });
    } catch (e) {
      if (id === run) failed(e);
    }
  };

  const loadOlder = (): Promise<void> => {
    if (older) return older;
    if (next === null || !active) return Promise.resolve();
    const id = run;
    const after = next;
    put({ older: 'loading' });
    older = bus
      .query('news.search', { ...active, limit: opts.pageSize, after })
      .then(
        (page) => {
          // The list started over meanwhile: this page belongs to the old one.
          if (id !== run || next !== after) return;
          pages++;
          next = pages < opts.maxPages ? page.next : null;
          oldestSeen = page.items.at(-1)?.first_seen_us ?? 0;
          put({ items: add(page.items), error: null, older: olderState() });
        },
        (e: unknown) => {
          if (id !== run) return;
          failed(e);
          put({ older: olderState() });
        },
      )
      .finally(() => (older = null));
    return older;
  };

  const key = createMemo(() => {
    const f = filter();
    return f && JSON.stringify([f.coin ?? null, f.kind ?? null]);
  });
  createEffect(key, (k) => {
    const id = ++run;
    known = new Map();
    newestSeen = 0;
    oldestSeen = Infinity;
    next = null;
    older = null;
    if (k === null) {
      active = null;
      put(IDLE);
      return;
    }
    const [coin, kind] = JSON.parse(k) as [string | null, string | null];
    active = { ...(coin ? { coin } : {}), ...(kind ? { kind } : {}) };
    put({ ...IDLE, status: 'loading' });
    void first(id);
    const timer = setInterval(() => void poll(id), NEWS_POLL_MS);
    return () => {
      clearInterval(timer);
      run++;
    };
  });

  return {
    view,
    loadOlder,
    async reach(us) {
      const id = run;
      while (id === run && next !== null && oldestSeen > us) {
        const before = next;
        await loadOlder();
        // A failed page: the next move of the chart asks again.
        if (next === before) return;
      }
    },
    retry() {
      if (!active) return;
      put({ status: now.items.length > 0 ? 'ready' : 'loading', error: null });
      void poll(run);
    },
  };
}
