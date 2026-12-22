import { US_PER_DAY, US_PER_MINUTE, type DemoClock } from './clock';
import { unit } from './rng';

/**
 * Invented headlines for the demo mode: a pure function of the seed and the
 * time, like the market itself. They name coins only, never a real company or
 * person, and link to example.com, which is reserved for examples.
 */

export interface DemoNewsItem {
  /** Number of the time slot the item belongs to: unique, and grows with time. */
  slot: number;
  firstSeenUs: number;
  publishedUs: number;
  source: string;
  kind: DemoNewsKind;
  lang: 'en';
  title: string;
  url: string;
  coins: string[];
}

export type DemoNewsKind = 'media' | 'wire' | 'regulator' | 'macro';

export interface DemoNewsQuery {
  coin?: string | undefined;
  text?: string | undefined;
  kind?: string | undefined;
  source?: string | undefined;
  lang?: string | undefined;
  /** First seen at or after, µs. */
  fromUs?: number | undefined;
  /** First seen before, µs. */
  toUs?: number | undefined;
  order?: 'desc' | 'asc' | undefined;
  /** Slot of the last item already read. */
  afterSlot?: number | undefined;
  limit: number;
}

/** One headline is seen in every slot. */
const SLOT_US = 20 * US_PER_MINUTE;
/** How far back the invented archive goes. */
const ARCHIVE_US = 60 * US_PER_DAY;

const COINS = ['BTC', 'BTC', 'BTC', 'BTC', 'ETH', 'ETH', 'ETH', 'SOL', 'SOL', 'XRP', 'BNB', 'DOGE', 'LINK', 'TON', 'ADA', 'AVAX'] as const;

const KINDS: readonly { kind: DemoNewsKind; share: number; sources: readonly string[]; titles: readonly string[] }[] = [
  {
    kind: 'media',
    share: 0.6,
    sources: ['demo-coin-daily', 'demo-chain-post'],
    titles: [
      '{coin} holds its range as traders wait for the next move',
      '{coin} futures open interest climbs for a third day',
      'What {coin} order books say about the week ahead',
      '{coin} volume doubles overnight on the demo market',
      'Large {coin} holders move coins off exchanges',
      '{coin} funding turns negative for the first time this month',
      '{coin} and {other} trade in step again',
      'Developers ship a {coin} network upgrade on schedule',
    ],
  },
  {
    kind: 'wire',
    share: 0.3,
    sources: ['demo-business-wire'],
    titles: [
      'Stocks open higher as bond yields ease',
      'Dollar steady ahead of inflation data',
      'Oil slips on a larger than expected inventory build',
      'Chip makers lead gains in early trading',
      'Fund managers raise cash, survey finds',
    ],
  },
  { kind: 'regulator', share: 0.04, sources: ['demo-regulator'], titles: ['Regulator opens a consultation on custody rules', 'Regulator publishes its agenda for the next quarter'] },
  { kind: 'macro', share: 0.06, sources: ['demo-central-bank'], titles: ['Central bank keeps its key rate unchanged', 'Central bank releases the minutes of its last meeting'] },
];

const pick = <T>(list: readonly T[], u: number): T => list[Math.min(list.length - 1, Math.floor(u * list.length))]!;

/** The headline of one slot. */
export function demoNewsItem(seed: number, slot: number): DemoNewsItem {
  const u = (part: number) => unit(seed, slot, part, 0x6e657773);
  let share = u(0);
  const group = KINDS.find((k) => (share -= k.share) < 0) ?? KINDS[0]!;
  const coin = pick(COINS, u(1));
  const other = coin === 'BTC' ? 'ETH' : 'BTC';
  const template = pick(group.titles, u(2));
  const coins = [...(template.includes('{coin}') ? [coin] : []), ...(template.includes('{other}') ? [other] : [])];
  // Whole seconds, like the times real sources give.
  const firstSeenUs = slot * SLOT_US + Math.floor(u(3) * 1200) * 1_000_000;
  return {
    slot,
    firstSeenUs,
    publishedUs: firstSeenUs - (60 + Math.floor(u(4) * 840)) * 1_000_000,
    source: pick(group.sources, u(5)),
    kind: group.kind,
    lang: 'en',
    title: template.replace('{coin}', coin).replace('{other}', other),
    url: `https://example.com/demo-news/${slot}`,
    coins,
  };
}

/** One page of invented headlines, by the time they were first seen. */
export function demoNews(seed: number, clock: DemoClock, q: DemoNewsQuery): { items: DemoNewsItem[]; more: boolean } {
  const now = clock.nowUs();
  const slotOf = (us: number) => Math.floor(us / SLOT_US);
  let low = Math.max(slotOf(now - ARCHIVE_US), q.fromUs === undefined ? 0 : slotOf(q.fromUs));
  let high = Math.min(slotOf(now), q.toUs === undefined ? Infinity : slotOf(q.toUs));
  const asc = q.order === 'asc';
  if (q.afterSlot !== undefined) {
    if (asc) low = Math.max(low, q.afterSlot + 1);
    else high = Math.min(high, q.afterSlot - 1);
  }
  const text = q.text?.toLowerCase();
  const coin = q.coin?.toUpperCase();
  const items: DemoNewsItem[] = [];
  for (let slot = asc ? low : high; asc ? slot <= high : slot >= low; slot += asc ? 1 : -1) {
    const item = demoNewsItem(seed, slot);
    if (item.firstSeenUs > now || item.firstSeenUs < (q.fromUs ?? 0) || item.firstSeenUs >= (q.toUs ?? Infinity)) continue;
    if (coin && !item.coins.includes(coin)) continue;
    if (q.kind && item.kind !== q.kind) continue;
    if (q.source && item.source !== q.source) continue;
    if (q.lang && item.lang !== q.lang) continue;
    if (text && !item.title.toLowerCase().includes(text)) continue;
    if (items.length === q.limit) return { items, more: true };
    items.push(item);
  }
  return { items, more: false };
}
