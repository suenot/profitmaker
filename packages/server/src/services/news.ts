import { DEFAULT_SEED, demoNews, demoNewsItem } from '@profitmaker/demo-exchange';
import { asTsUs, type CommandArgs, type NewsItem, type NewsPage, type NewsSource, type NewsSources } from '@profitmaker/types/contract';
import { z } from 'zod';
import { ContractError } from '../market/errors';
import { readDemoSettings } from '../providers';
import { isDemoMode } from '../providers/demoMode';
import { newsWarehouse, type NewsWarehouse } from './newsConfig';
import { outboundTimeout } from './outboundFetch';

/**
 * Headlines from the news warehouse (#312), read through its HTTP API and
 * never from its database; newsConfig.ts names its settings. Without an
 * address the news.* commands answer NOT_SUPPORTED. Demo mode serves invented
 * headlines and never calls the warehouse.
 */

type Env = Record<string, string | undefined>;
type SearchInput = CommandArgs<'news.search'>;

/** Every open terminal asks the same few questions, and headlines arrive minutes late anyway. */
export const NEWS_CACHE_MS = 30_000;
const NEWS_CACHE_MAX = 200;
/** A headline is a line; a longer one is a broken feed. */
const TITLE_MAX = 500;

/**
 * The coin behind a market's base currency: exchanges list small coins in lots
 * (1000PEPE, 1MBABYDOGE, kSHIB), headlines name the coin.
 */
export function newsCoin(base: string): string {
  return base.replace(/^(?:1000000|100000|10000|1000|1M)(?=[A-Za-z])/, '').replace(/^k(?=[A-Z]{2})/, '').toUpperCase();
}

const upstreamItem = z.object({
  id: z.union([z.number().int(), z.string().min(1)]),
  first_seen_us: z.number().int().positive(),
  published_us: z.number().int().positive().nullish(),
  source: z.string().min(1),
  kind: z.string().min(1).max(40),
  lang: z.string().nullish(),
  title: z.string(),
  url: z.string(),
  coins: z.array(z.string().min(1)).catch([]),
});
const upstreamPage = z.object({ items: z.array(z.unknown()), next: z.string().nullish() });
const upstreamSource = z.object({
  source: z.string().min(1),
  kind: z.string().min(1).max(40),
  articles: z.number().int().nonnegative(),
  first_us: z.number().int().positive().nullish(),
  last_us: z.number().int().positive().nullish(),
});

/** A page opens these links: only web addresses pass. */
function webUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** One stored headline in the contract, or null for a row no reader could use. */
export function toNewsItem(raw: unknown): NewsItem | null {
  const parsed = upstreamItem.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  const url = webUrl(r.url);
  const title = r.title.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!url || !title) return null;
  return {
    id: String(r.id),
    // A source clock that runs ahead must not put a headline into the future.
    ts_us: asTsUs(Math.min(r.published_us ?? r.first_seen_us, r.first_seen_us)),
    first_seen_us: asTsUs(r.first_seen_us),
    source: r.source,
    kind: r.kind,
    lang: r.lang ?? null,
    title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title,
    url,
    coins: r.coins,
  };
}

async function ask(warehouse: NewsWarehouse, path: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${warehouse.base}${path}`, {
      headers: { accept: 'application/json', ...(warehouse.token ? { authorization: `Bearer ${warehouse.token}` } : {}) },
      redirect: 'error',
      signal: outboundTimeout(),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw ContractError.of('TIMEOUT', 'The news source did not answer in time. Try again.');
    throw ContractError.of('UPSTREAM_UNAVAILABLE', 'The news source cannot be reached.');
  }
  if (response.status === 401 || response.status === 403) {
    throw ContractError.of('UPSTREAM_UNAVAILABLE', "The news source refused this server's token. Check NEWS_WAREHOUSE_TOKEN.");
  }
  if (response.status === 400 || response.status === 422) throw ContractError.of('BAD_REQUEST', 'The news source refused the request. Check the filters and the after value.');
  if (response.status === 429) throw ContractError.of('RATE_LIMITED', 'Too many news requests. Try again later.');
  if (!response.ok) throw ContractError.of('UPSTREAM_UNAVAILABLE', `The news source answered ${response.status}.`);
  try {
    return await response.json();
  } catch {
    throw ContractError.of('UPSTREAM_UNAVAILABLE', 'The news source sent an answer this server cannot read.');
  }
}

const unreadable = () => ContractError.of('UPSTREAM_UNAVAILABLE', 'The news source sent an answer this server cannot read.');

interface Entry {
  at: number;
  value: Promise<unknown>;
}
const cache = new Map<string, Entry>();

export function clearNewsCache(): void {
  cache.clear();
}

/** One request per question at a time, its answer kept for {@link NEWS_CACHE_MS}. A failure is not kept. */
function cached<T>(key: string, read: () => Promise<T>): Promise<T> {
  const now = performance.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < NEWS_CACHE_MS) return hit.value as Promise<T>;
  const value = read();
  cache.delete(key);
  const entry: Entry = { at: now, value };
  cache.set(key, entry);
  while (cache.size > NEWS_CACHE_MAX) cache.delete(cache.keys().next().value!);
  value.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return value;
}

function required(env: Env): NewsWarehouse {
  const warehouse = newsWarehouse(env);
  if (!warehouse) throw ContractError.of('NOT_SUPPORTED', 'This server has no news source. Set NEWS_WAREHOUSE_URL on the server to connect one.');
  return warehouse;
}

function demoSearch(env: Env, i: SearchInput): NewsPage {
  const { seed = DEFAULT_SEED, clock } = readDemoSettings(env);
  if (i.after !== undefined && !/^\d{1,12}$/.test(i.after)) throw ContractError.of('BAD_REQUEST', 'after is not a value news.search gave.');
  const { items, more } = demoNews(seed, clock, {
    coin: i.coin === undefined ? undefined : newsCoin(i.coin),
    text: i.query,
    kind: i.kind,
    source: i.source,
    lang: i.lang,
    fromUs: i.from_us,
    toUs: i.to_us,
    order: i.order,
    afterSlot: i.after === undefined ? undefined : Number(i.after),
    limit: i.limit,
  });
  return {
    items: items.map((n) => ({
      id: `demo-${n.slot}`,
      ts_us: asTsUs(n.publishedUs),
      first_seen_us: asTsUs(n.firstSeenUs),
      source: n.source,
      kind: n.kind,
      lang: n.lang,
      title: n.title,
      url: n.url,
      coins: n.coins,
    })),
    next: more ? String(items[items.length - 1]!.slot) : null,
  };
}

/** Headlines by coin, words, source, kind and time; newest first unless asked otherwise. */
export async function searchNews(i: SearchInput, env: Env = process.env): Promise<NewsPage> {
  if (isDemoMode(env)) return demoSearch(env, i);
  const warehouse = required(env);
  const q = new URLSearchParams();
  const set = (name: string, value: string | number | undefined) => value !== undefined && q.set(name, String(value));
  set('coin', i.coin === undefined ? undefined : newsCoin(i.coin));
  set('q', i.query);
  set('kind', i.kind);
  set('source', i.source);
  set('lang', i.lang);
  set('from_us', i.from_us);
  set('to_us', i.to_us);
  set('order', i.order);
  set('after', i.after);
  set('limit', i.limit);
  const path = `/v1/news?${q}`;
  return cached(`${warehouse.base}${path}`, async () => {
    const page = upstreamPage.safeParse(await ask(warehouse, path));
    if (!page.success) throw unreadable();
    return { items: page.data.items.map(toNewsItem).filter((n) => n !== null), next: page.data.next ?? null };
  });
}

/** The sources behind {@link searchNews}. */
export async function newsSources(env: Env = process.env): Promise<NewsSources> {
  if (isDemoMode(env)) return demoSources(env);
  const warehouse = required(env);
  return cached(`${warehouse.base}/v1/sources`, async () => {
    const rows = z.array(z.unknown()).safeParse(await ask(warehouse, '/v1/sources'));
    if (!rows.success) throw unreadable();
    const sources = rows.data.flatMap((raw): NewsSource[] => {
      const r = upstreamSource.safeParse(raw);
      if (!r.success) return [];
      const { source, kind, articles, first_us, last_us } = r.data;
      return [{ source, kind, articles, first_ts_us: first_us ? asTsUs(first_us) : null, last_ts_us: last_us ? asTsUs(last_us) : null }];
    });
    return { sources };
  });
}

function demoSources(env: Env): NewsSources {
  const { seed = DEFAULT_SEED, clock } = readDemoSettings(env);
  const byId = new Map<string, NewsSource>();
  for (const { slot } of demoNews(seed, clock, { order: 'asc', limit: Infinity }).items) {
    const n = demoNewsItem(seed, slot);
    const s = byId.get(n.source);
    if (!s) byId.set(n.source, { source: n.source, kind: n.kind, articles: 1, first_ts_us: asTsUs(n.firstSeenUs), last_ts_us: asTsUs(n.firstSeenUs) });
    else {
      s.articles++;
      s.last_ts_us = asTsUs(n.firstSeenUs);
    }
  }
  return { sources: [...byId.values()].sort((a, b) => b.articles - a.articles) };
}
