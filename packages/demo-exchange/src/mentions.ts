import { US_PER_DAY, type DemoClock } from './clock';
import { fnv1a, unit } from './rng';

/**
 * Invented social mentions for the demo mode: a pure function of the seed, the
 * coin and the day, like the market itself. They say nothing about the coin.
 */
export interface DemoMentionDay {
  /** YYYY-MM-DD, UTC. */
  date: string;
  mentions: number;
  /** Sentiment, 0 (very bearish) to 100 (very bullish); null on a day with too few posts to tell. */
  index: number | null;
}

const SALT = 0x6d656e74;
/** Days one mood lasts before it turns into the next. */
const MOOD_DAYS = 9;
/** Fewer mentions than this say nothing about the mood. */
const INDEX_MIN = 8;

/** The last `days` days, today included, oldest first. */
export function demoMentions(seed: number, clock: DemoClock, q: { coin: string; days: number }): DemoMentionDay[] {
  const coin = fnv1a(q.coin.toUpperCase());
  const today = Math.floor(clock.nowUs() / US_PER_DAY);
  const u = (day: number, part: number) => unit(seed, coin, day, part, SALT);
  // Most coins are talked about little, a few a lot.
  const usual = 12 + 2400 * u(0, 0) ** 4;
  return Array.from({ length: q.days }, (_, i) => {
    const day = today - q.days + 1 + i;
    const week = 1 + 0.18 * Math.sin((2 * Math.PI * day) / 7);
    const burst = u(day, 1) < 0.07 ? 2 + 3 * u(day, 2) : 1;
    const mentions = Math.round(usual * week * burst * (0.75 + 0.5 * u(day, 3)));
    const turn = (day % MOOD_DAYS) / MOOD_DAYS;
    const mood = (n: number) => 28 + 48 * u(Math.floor(day / MOOD_DAYS) + n, 4);
    const index = Math.round(mood(0) * (1 - turn) + mood(1) * turn + 8 * (u(day, 5) - 0.5));
    return { date: new Date((day * US_PER_DAY) / 1000).toISOString().slice(0, 10), mentions, index: mentions < INDEX_MIN ? null : index };
  });
}
