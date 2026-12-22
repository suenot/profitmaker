import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { NewsItem, NewsPage, RuntimeInfo } from '@profitmaker/types/contract';
import { ApiError } from '../server/http';
import type { Bus } from '../sync/bus';
import News from './news/News';
import { byDay, coinOf, readNewsConfig, siteOf, timeNote } from './news/model';
import { envFor, fakeData, tick } from './testing';

const MIN_US = 60_000_000;
/** 2026-12-18 12:00 UTC. */
const NOON = Date.UTC(2026, 11, 18, 12) * 1000;
const item = (id: string, min: number, over: Partial<NewsItem> = {}): NewsItem =>
  ({ id, ts_us: NOON + min * MIN_US, first_seen_us: NOON + (min + 7) * MIN_US, source: 'demo', kind: 'media', lang: 'en', title: `Title ${id}`, url: `https://www.example.com/${id}`, coins: ['BTC'], ...over }) as NewsItem;

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 3; i++) {
    flush();
    await tick();
  }
  flush();
}

function mount(answer: (q: Record<string, unknown>) => NewsPage, config: Record<string, unknown> = {}, opts: { instrument?: boolean; tz?: string; news?: boolean; pair?: string } = {}) {
  const query = vi.fn(async (_n: string, q: Record<string, unknown>) => answer(q));
  const made = envFor('news', config, fakeData().data, {
    bus: { query } as unknown as Partial<Bus>,
    ...(opts.instrument === undefined ? {} : { instrument: opts.instrument }),
    ...(opts.tz ? { tz: opts.tz } : {}),
    ...(opts.pair ? { group: { trading_pair: opts.pair } } : {}),
  });
  if (opts.news !== undefined) made.env.system.runtime = () => ({ features: { news: opts.news } }) as unknown as RuntimeInfo;
  render(() => <News {...made.env} />);
  return { query, writes: made.writes };
}

describe('news model', () => {
  it('reads the coin of a pair as headlines name it', () => {
    expect(['BTC/USDT', 'BTC/USDT:USDT', '1000PEPE/USDT:USDT', '1000000MOG/USDT', 'kPEPE/USDC:USDC', '1INCH/USDT', 'KAS/USDT'].map(coinOf)).toEqual(['BTC', 'BTC', 'PEPE', 'MOG', 'PEPE', '1INCH', 'KAS']);
  });

  it('keeps a known feed and drops a foreign one', () => {
    expect(readNewsConfig({ feed: 'macro' }).feed).toBe('macro');
    expect(readNewsConfig({ feed: 'gdelt' }).feed).toBe('coin');
  });

  it('splits days in the terminal zone', () => {
    const list = [item('a', 10 * 60), item('b', 0), item('c', -13 * 60)];
    expect(byDay(list, 'utc').map((d) => [d.day, d.items.length])).toEqual([['Dec 18, 2026', 2], ['Dec 17, 2026', 1]]);
    expect(byDay(list, 'utc+3').map((d) => [d.day, d.items.length])).toEqual([['Dec 19, 2026', 1], ['Dec 18, 2026', 2]]);
  });

  it('says how late a headline got here', () => {
    expect(timeNote(item('a', 0), 'utc')).toBe('Published Dec 18, 2026, 12:00, reached this feed 7 min later');
    expect(timeNote(item('a', 0, { first_seen_us: NOON as never }), 'utc')).toBe('Published Dec 18, 2026, 12:00');
    expect(timeNote(item('a', 0, { first_seen_us: (NOON + 300 * MIN_US) as never }), 'utc')).toContain('5 h later');
  });

  it('names the site a link leads to', () => {
    expect(siteOf('https://www.example.com/x')).toBe('example.com');
    expect(siteOf('nonsense')).toBe('');
  });
});

describe('News body', () => {
  it("shows headlines about the pair's coin with links to their sources", async () => {
    const { query } = mount(() => ({ items: [item('a', 5, { coins: ['BTC', 'ETH'] }), item('b', -24 * 60)], next: null }), {}, { tz: 'utc+3' });
    await settle();
    expect(query).toHaveBeenCalledWith('news.search', { coin: 'BTC', limit: 50 });
    const link = screen.getByRole('link', { name: 'Title a' }) as HTMLAnchorElement;
    expect(link.href).toBe('https://www.example.com/a');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.target).toBe('_blank');
    const row = document.querySelector('[data-pm-headline="a"]')!;
    expect(row.textContent).toContain('15:05');
    expect(row.textContent).toContain('example.com');
    // Every row names the feed's coin, so only the other one is written.
    expect(row.textContent).toContain('ETH');
    expect(row.textContent).not.toContain('BTC');
    expect(screen.getByText('Dec 17, 2026')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'BTC' }).getAttribute('aria-checked')).toBe('true');
  });

  it('switches to another feed and remembers it', async () => {
    const { query, writes } = mount(() => ({ items: [], next: null }));
    await settle();
    fireEvent.click(screen.getByRole('radio', { name: 'Central banks' }));
    await settle();
    expect(writes).toEqual([{ feed: 'macro' }]);
    expect(query).toHaveBeenLastCalledWith('news.search', { kind: 'macro', limit: 50 });
    expect(screen.getByText('No headlines here yet')).toBeTruthy();
  });

  it('offers crypto news when no headline names the coin', async () => {
    const { writes } = mount(() => ({ items: [], next: null }), {}, { pair: 'PEPE/USDT' });
    await settle();
    expect(screen.getByText('No headlines about PEPE')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show crypto news' }));
    expect(writes).toEqual([{ feed: 'media' }]);
  });

  it('shows crypto news without a pair', async () => {
    const { query } = mount(() => ({ items: [item('a', 0)], next: null }), {}, { instrument: false });
    await settle();
    expect(query).toHaveBeenCalledWith('news.search', { kind: 'media', limit: 50 });
    expect(screen.queryByRole('radio', { name: 'BTC' })).toBeNull();
    // Here the coin is news.
    expect(document.querySelector('[data-pm-headline="a"]')!.textContent).toContain('BTC');
  });

  it('leaves out the bulk archive', async () => {
    mount(() => ({ items: [item('a', 0, { kind: 'gdelt' as never }), item('b', 0)], next: null }));
    await settle();
    expect(screen.queryByText('Title a')).toBeNull();
    expect(screen.getByText('Title b')).toBeTruthy();
  });

  it('loads older headlines', async () => {
    const { query } = mount((q) => (q.after ? { items: [item('b', -9)], next: null } : { items: [item('a', 0)], next: 'cursor' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Show older headlines' }));
    await settle();
    expect(query).toHaveBeenLastCalledWith('news.search', { coin: 'BTC', limit: 50, after: 'cursor' });
    expect(screen.getByText('Title b')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show older headlines' })).toBeNull();
  });

  it('says why nothing loaded and tries again', async () => {
    let down = true;
    mount(() => {
      if (down) throw new ApiError('UPSTREAM_UNAVAILABLE', 'The news source does not answer', 502, true);
      return { items: [item('a', 0)], next: null };
    });
    await settle();
    expect(screen.getByText('The news source does not answer')).toBeTruthy();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(screen.queryByText('The news source does not answer')).toBeNull();
    expect(screen.getByText('Title a')).toBeTruthy();
  });

  it('explains a server without news and does not ask it', async () => {
    const { query } = mount(() => ({ items: [], next: null }), {}, { news: false });
    await settle();
    expect(screen.getByText('News is not connected')).toBeTruthy();
    expect(query).not.toHaveBeenCalled();
  });
});
