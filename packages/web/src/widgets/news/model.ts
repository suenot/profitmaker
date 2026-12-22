import type { NewsItem } from '@profitmaker/types/contract';
import { formatDay, formatHourMinute } from '../../lib/time';
import { oneOf, readConfig, type Schema } from '../config';

/** Pure parts of the News widget and of the news marks on the chart. */

/** The feeds of the widget. coin is the pair's coin; the others are kinds of source. */
export type NewsFeedId = 'coin' | 'media' | 'wire' | 'regulator' | 'macro';

/**
 * One feed at a time instead of all news at once: business press writes
 * several times more than crypto media and would bury it.
 */
export const NEWS_FEEDS: readonly { id: Exclude<NewsFeedId, 'coin'>; label: string }[] = [
  { id: 'media', label: 'Crypto' },
  { id: 'wire', label: 'Business' },
  { id: 'regulator', label: 'Regulators' },
  { id: 'macro', label: 'Central banks' },
];

export interface NewsConfig {
  feed: NewsFeedId;
}

export const NEWS_DEFAULTS: NewsConfig = { feed: 'coin' };
const SCHEMA: Schema<NewsConfig> = { feed: oneOf<NewsFeedId>(['coin', ...NEWS_FEEDS.map((f) => f.id)]) };

export function readNewsConfig(raw: Readonly<Record<string, unknown>> | null | undefined): NewsConfig {
  return readConfig(raw, NEWS_DEFAULTS, SCHEMA);
}

/** The coin of a pair, as headlines name it: BTC/USDT:USDT is BTC, 1000PEPE/USDT is PEPE. */
export function coinOf(symbol: string): string {
  const base = symbol.split('/')[0]!.trim();
  return base.replace(/^(?:1000000|100000|10000|1000|1M)(?=[A-Za-z])/, '').replace(/^k(?=[A-Z]{2})/, '').toUpperCase();
}

/** The bulk archive holds pages of every kind: it is for research, not for a reader. */
export const forReaders = (n: NewsItem): boolean => n.kind !== 'gdelt';

/** Where the link leads, as people name the site: coindesk.com. */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** The headlines in runs of one day in the terminal's time zone; the order is kept. */
export function byDay(items: readonly NewsItem[], tz: string): { day: string; items: NewsItem[] }[] {
  const days: { day: string; items: NewsItem[] }[] = [];
  for (const n of items) {
    const day = formatDay(n.ts_us, tz);
    const last = days[days.length - 1];
    if (last?.day === day) last.items.push(n);
    else days.push({ day, items: [n] });
  }
  return days;
}

const US_PER_MINUTE = 60_000_000;

/** When it was published and how much later this terminal could show it. */
export function timeNote(n: NewsItem, tz: string): string {
  const published = `Published ${formatDay(n.ts_us, tz)}, ${formatHourMinute(n.ts_us, tz)}`;
  const min = Math.round((n.first_seen_us - n.ts_us) / US_PER_MINUTE);
  if (min < 1) return published;
  const late = min < 60 ? `${min} min` : min < 48 * 60 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} days`;
  return `${published}, reached this feed ${late} later`;
}
