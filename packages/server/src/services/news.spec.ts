import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS, newsPageSchema, newsSourcesSchema, type CommandArgs } from '@profitmaker/types/contract';
import { NEWS_CACHE_MS, clearNewsCache, newsCoin, newsSources, searchNews, toNewsItem } from './news';
import { hasNews, newsWarehouse } from './newsConfig';

const T0 = 1_766_000_000_000_000;
const ENV = { NEWS_WAREHOUSE_URL: 'http://warehouse:8799/', NEWS_WAREHOUSE_TOKEN: 'not-a-real-token' };
const row = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  first_seen_us: T0 + id * 1_000_000,
  published_us: T0 + id * 1_000_000 - 60_000_000,
  source: 'coindesk',
  kind: 'media',
  lang: 'en',
  title: `Headline ${id}`,
  url: `https://news.example/${id}`,
  coins: ['BTC'],
  ...over,
});
const ask = (input: Record<string, unknown> = {}): CommandArgs<'news.search'> => COMMANDS['news.search'].input.parse(input);
const answer = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

let fetchMock: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;

beforeEach(() => {
  clearNewsCache();
  fetchMock = vi.fn(async () => answer({ items: [row(1)], next: null }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('news settings', () => {
  it('is on with an http(s) address or in demo mode', () => {
    expect(hasNews({})).toBe(false);
    expect(hasNews(ENV)).toBe(true);
    expect(hasNews({ PROFITMAKER_DEMO: '1' })).toBe(true);
    expect(newsWarehouse(ENV)).toEqual({ base: 'http://warehouse:8799', token: 'not-a-real-token' });
    expect(newsWarehouse({ NEWS_WAREHOUSE_URL: 'https://host/news/' })).toEqual({ base: 'https://host/news', token: null });
  });

  it('reports an unusable address once, without its value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(newsWarehouse({ NEWS_WAREHOUSE_URL: 'user:pass@host' })).toBeNull();
    expect(newsWarehouse({ NEWS_WAREHOUSE_URL: 'user:pass@host' })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain('pass');
  });
});

describe('newsCoin', () => {
  it('reduces a lot ticker to its coin and leaves the others alone', () => {
    expect(['1000PEPE', '1000000MOG', '1MBABYDOGE', 'kSHIB', 'btc', 'KAVA', '1INCH', 'S'].map(newsCoin)).toEqual(['PEPE', 'MOG', 'BABYDOGE', 'SHIB', 'BTC', 'KAVA', '1INCH', 'S']);
  });
});

describe('toNewsItem', () => {
  it('gives the publication time, never later than the time it was first seen', () => {
    expect(toNewsItem(row(1))).toMatchObject({ id: '1', ts_us: T0 - 59_000_000, first_seen_us: T0 + 1_000_000 });
    expect(toNewsItem(row(1, { published_us: null }))!.ts_us).toBe(T0 + 1_000_000);
    expect(toNewsItem(row(1, { published_us: T0 + 9_000_000 }))!.ts_us).toBe(T0 + 1_000_000);
  });

  it('drops a row with a link that is not a web address, no title or no time', () => {
    for (const bad of [{ url: 'javascript:alert(1)' }, { url: 'data:text/html,x' }, { url: '/relative' }, { title: ' \n ' }, { first_seen_us: null }]) {
      expect(toNewsItem(row(1, bad))).toBeNull();
    }
  });

  it('keeps a title on one line and bounded', () => {
    expect(toNewsItem(row(1, { title: 'A\u202e\nB\t C' }))!.title).toBe('A B C');
    expect(toNewsItem(row(1, { title: 'x'.repeat(900) }))!.title).toHaveLength(500);
  });
});

describe('searchNews', () => {
  it('asks the warehouse with the token and answers in the contract', async () => {
    fetchMock.mockResolvedValue(answer({ items: [row(2), row(1, { url: 'ftp://x' }), 'junk'], next: '5:1' }));
    const page = await searchNews(ask({ coin: '1000PEPE', query: 'a b', kind: 'media', from_us: 5, limit: 20 }), ENV);
    expect(newsPageSchema.parse(page)).toEqual(page);
    expect(page.items.map((n) => n.id)).toEqual(['2']);
    expect(page.next).toBe('5:1');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://warehouse:8799/v1/news?coin=PEPE&q=a+b&kind=media&from_us=5&order=desc&limit=20');
    expect(init.headers).toMatchObject({ authorization: 'Bearer not-a-real-token' });
  });

  it('shares one request between callers and asks again after the cache time', async () => {
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    await Promise.all([searchNews(ask({ coin: 'BTC' }), ENV), searchNews(ask({ coin: 'btc' }), ENV)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await searchNews(ask({ coin: 'ETH' }), ENV);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    now += NEWS_CACHE_MS;
    fetchMock.mockResolvedValue(answer({ items: [], next: null }));
    expect((await searchNews(ask({ coin: 'BTC' }), ENV)).items).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('names what went wrong, never the token, and does not keep a failure', async () => {
    const failed = async (answered: () => Promise<Response>) => {
      fetchMock.mockImplementation(answered);
      const error = await searchNews(ask(), ENV).then(() => null, (e: unknown) => e as { body: { code: string; message: string } });
      expect(error!.body.message).not.toContain('not-a-real-token');
      return error!.body.code;
    };
    expect(await failed(async () => answer('no', 401))).toBe('UPSTREAM_UNAVAILABLE');
    expect(await failed(async () => answer('no', 400))).toBe('BAD_REQUEST');
    expect(await failed(async () => answer('no', 429))).toBe('RATE_LIMITED');
    expect(await failed(async () => answer('<html>'))).toBe('UPSTREAM_UNAVAILABLE');
    expect(await failed(async () => answer({ rows: [] }))).toBe('UPSTREAM_UNAVAILABLE');
    expect(await failed(() => Promise.reject(new TypeError('connect not-a-real-token')))).toBe('UPSTREAM_UNAVAILABLE');
    expect(await failed(() => Promise.reject(new DOMException('late', 'TimeoutError')))).toBe('TIMEOUT');
    fetchMock.mockResolvedValue(answer({ items: [row(1)], next: null }));
    expect((await searchNews(ask(), ENV)).items).toHaveLength(1);
  });

  it('says there is no news source when none is set', async () => {
    await expect(searchNews(ask(), {})).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(newsSources({})).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('newsSources', () => {
  it('answers in the contract', async () => {
    fetchMock.mockResolvedValue(answer([{ source: 'sec', kind: 'regulator', articles: 31, first_us: T0, last_us: T0 + 1 }, { source: '' }]));
    const value = await newsSources(ENV);
    expect(newsSourcesSchema.parse(value)).toEqual(value);
    expect(value.sources).toEqual([{ source: 'sec', kind: 'regulator', articles: 31, first_ts_us: T0, last_ts_us: T0 + 1 }]);
  });
});

describe('demo news', () => {
  const DEMO = { PROFITMAKER_DEMO: '1', PROFITMAKER_DEMO_NOW: '2026-12-18T12:00:00Z', ...ENV };

  it('is invented, repeats on a frozen clock and never calls the warehouse', async () => {
    const page = await searchNews(ask({ coin: 'BTC', limit: 20 }), DEMO);
    expect(newsPageSchema.parse(page)).toEqual(page);
    expect(page.items).toHaveLength(20);
    expect(page.items.every((n) => n.coins.includes('BTC') && n.url.startsWith('https://example.com/'))).toBe(true);
    expect(await searchNews(ask({ coin: 'BTC', limit: 20 }), DEMO)).toEqual(page);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('pages without a gap or a repeat, both ways', async () => {
    const all = (await searchNews(ask({ limit: 60 }), DEMO)).items.map((n) => n.id);
    const first = await searchNews(ask({ limit: 30 }), DEMO);
    const second = await searchNews(ask({ limit: 30, after: first.next! }), DEMO);
    expect([...first.items, ...second.items].map((n) => n.id)).toEqual(all);
    const from_us = second.items.at(-1)!.first_seen_us;
    const up = await searchNews(ask({ limit: 500, order: 'asc', from_us }), DEMO);
    expect(up.items.map((n) => n.id)).toEqual([...all].reverse());
    await expect(searchNews(ask({ after: 'x' }), DEMO)).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
  });

  it('lists its sources', async () => {
    const value = await newsSources(DEMO);
    expect(newsSourcesSchema.parse(value)).toEqual(value);
    expect(value.sources.map((s) => s.kind).sort()).toEqual(['macro', 'media', 'media', 'regulator', 'wire']);
  });
});
