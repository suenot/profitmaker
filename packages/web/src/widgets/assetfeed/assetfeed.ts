import type { AssetFeedPoint } from '@profitmaker/types/contract';

/**
 * Pure helpers for the AssetFeed mentions widget: mapping a trading pair to a
 * coin AssetFeed knows, and turning two series (mentions per day, sentiment
 * index) into the few numbers the widget shows. The server asks AssetFeed
 * (`assetfeed.mentions`); nothing here touches the network or the UI.
 */

/** Quote currencies stripped from a pair to get the coin AssetFeed knows. */
const QUOTE_CURRENCIES = [
  'USDT', 'USDC', 'USD', 'BUSD', 'FDUSD', 'TUSD', 'DAI', 'EUR', 'GBP', 'JPY', 'BTC', 'ETH', 'BNB',
].sort((a, b) => b.length - a.length); // longest first, so FDUSD is not taken for USD

/**
 * `BTC/USDT`, `BTC/USDT:USDT` (swap) and `BTCUSDT` all give `BTC`. A pair whose
 * base is itself a quote currency (`ETH/BTC`) keeps its base, `ETH`.
 */
export function coinFromTradingPair(tradingPair: string | undefined): string | null {
  if (!tradingPair) return null;
  const pair = tradingPair.trim().toUpperCase();
  if (!pair) return null;

  if (pair.includes('/')) {
    const base = pair.split('/')[0]?.trim();
    return base ? base : null;
  }

  // A bare quote currency (BUSD, FDUSD) is a coin of its own, not USD with a prefix.
  if (QUOTE_CURRENCIES.includes(pair)) return pair;
  for (const quote of QUOTE_CURRENCIES) {
    if (pair.length > quote.length && pair.endsWith(quote)) {
      return pair.slice(0, pair.length - quote.length);
    }
  }
  return pair;
}

export type Mood = 'bullish' | 'neutral' | 'bearish' | 'unknown';

/** The index runs from 0 (very bearish) to 100 (very bullish); 40 to 60 is neutral. */
export function moodFromIndex(value: number | null | undefined): Mood {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'unknown';
  if (value > 60) return 'bullish';
  if (value < 40) return 'bearish';
  return 'neutral';
}

export interface AttentionSummary {
  /** Mentions on the latest day that has a count. */
  latest: number;
  /** The date of `latest`. */
  latestDate: string;
  /** `false` when the last day of the series has no count yet, so `latest` is an earlier day. */
  isLatestDay: boolean;
  /** Average mentions per day over the days before the latest one. */
  baseline: number;
  /** `latest / baseline`; `null` when there is no baseline to compare with. */
  ratio: number | null;
  isSpike: boolean;
}

/** A day counts as a spike when it holds at least this many times the usual mentions. */
export const SPIKE_RATIO = 2;
/** Below this baseline a ratio is noise (3 mentions vs 1 is not news). */
const MIN_BASELINE_FOR_SPIKE = 5;

/**
 * A day without a count (`null`) is skipped, never read as zero. When the last
 * day of the series has no count, `latest` is the newest earlier day, flagged by
 * `isLatestDay: false`, and no spike is reported for it.
 */
export function summarizeAttention(mentions: readonly AssetFeedPoint[]): AttentionSummary | null {
  const counted = mentions.filter((point): point is { date: string; value: number } => point.value !== null);
  if (counted.length === 0) return null;

  const latestPoint = counted[counted.length - 1]!;
  const latest = latestPoint.value;
  const isLatestDay = latestPoint === mentions[mentions.length - 1];
  const earlier = counted.slice(0, -1).map((point) => point.value);
  if (earlier.length === 0) {
    return { latest, latestDate: latestPoint.date, isLatestDay, baseline: 0, ratio: null, isSpike: false };
  }

  const baseline = earlier.reduce((sum, v) => sum + v, 0) / earlier.length;
  const ratio = baseline > 0 ? latest / baseline : null;
  const isSpike = isLatestDay && ratio !== null && baseline >= MIN_BASELINE_FOR_SPIKE && ratio >= SPIKE_RATIO;

  return { latest, latestDate: latestPoint.date, isLatestDay, baseline, ratio, isSpike };
}

/** The latest day that has an index value, so a day without enough posts does not blank the card. */
export function latestIndexPoint(index: readonly AssetFeedPoint[]): { date: string; value: number } | null {
  for (let i = index.length - 1; i >= 0; i--) {
    const point = index[i]!;
    if (point.value !== null) return { date: point.date, value: point.value };
  }
  return null;
}
