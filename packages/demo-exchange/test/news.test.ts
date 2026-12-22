import { describe, expect, it } from 'bun:test';
import { US_PER_DAY, US_PER_MINUTE, frozenClock } from '../src/clock';
import { demoNews, demoNewsItem, type DemoNewsQuery } from '../src/news';
import { NOW } from './helpers';

const read = (q: Partial<DemoNewsQuery> = {}, at = NOW, seed = 42) => demoNews(seed, frozenClock(at), { limit: 50, ...q });

describe('invented headlines', () => {
  it('are the same on every run and differ by seed', () => {
    expect(read()).toEqual(read());
    expect(read({}, NOW, 7).items).not.toEqual(read().items);
  });

  it('come newest first, none from the future, published before they were seen', () => {
    const { items, more } = read();
    expect(items).toHaveLength(50);
    expect(more).toBe(true);
    items.forEach((n, i) => {
      expect(Number.isSafeInteger(n.firstSeenUs)).toBe(true);
      expect(n.firstSeenUs).toBeLessThanOrEqual(NOW);
      expect(n.publishedUs).toBeLessThan(n.firstSeenUs);
      if (i) expect(n.firstSeenUs).toBeLessThan(items[i - 1]!.firstSeenUs);
    });
  });

  it('leave no placeholder in a title and name the coins it is about', () => {
    for (const n of read({ limit: 500 }).items) {
      expect(n.title).not.toMatch(/[{}]/);
      for (const coin of n.coins) expect(n.title).toContain(coin);
      expect(n.url.startsWith('https://example.com/')).toBe(true);
    }
  });

  it('are read by coin, kind, source, language and text', () => {
    const btc = read({ coin: 'btc' }).items;
    expect(btc.length).toBeGreaterThan(0);
    expect(btc.every((n) => n.coins.includes('BTC'))).toBe(true);
    expect(read({ kind: 'macro' }).items.every((n) => n.source === 'demo-central-bank')).toBe(true);
    expect(read({ source: 'demo-coin-daily' }).items.every((n) => n.kind === 'media')).toBe(true);
    expect(read({ lang: 'ru' }).items).toEqual([]);
    expect(read({ text: 'KEY RATE' }).items.every((n) => n.title.includes('key rate'))).toBe(true);
  });

  it('are read page by page both ways without a gap or a repeat', () => {
    const range = { fromUs: NOW - 2 * US_PER_DAY, toUs: NOW - US_PER_DAY };
    for (const order of ['desc', 'asc'] as const) {
      const whole = read({ ...range, order, limit: 500 });
      expect(whole.more).toBe(false);
      const slots: number[] = [];
      for (let after: number | undefined; ; ) {
        const page = read({ ...range, order, limit: 7, afterSlot: after });
        slots.push(...page.items.map((n) => n.slot));
        if (!page.more) break;
        after = page.items.at(-1)!.slot;
      }
      expect(slots).toEqual(whole.items.map((n) => n.slot));
    }
  });

  it('take the start of a range in and leave its end out', () => {
    const n = read({ limit: 3 }).items[1]!;
    expect(read({ fromUs: n.firstSeenUs, toUs: n.firstSeenUs + 1 }).items).toEqual([n]);
    expect(read({ fromUs: n.firstSeenUs - 1, toUs: n.firstSeenUs }).items).toEqual([]);
  });

  it('keep what was there when time moves on', () => {
    const before = read({ limit: 500 }).items;
    const after = read({ limit: 500 }, NOW + 40 * US_PER_MINUTE).items;
    expect(after.filter((n) => n.firstSeenUs <= NOW)).toEqual(before.slice(0, after.filter((n) => n.firstSeenUs <= NOW).length));
    expect(demoNewsItem(42, before[0]!.slot)).toEqual(before[0]!);
  });
});
