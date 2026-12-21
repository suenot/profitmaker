import type { LeverageMarket, LeverageResult, LeverageSetting } from '@profitmaker/types/contract';

/** Pairs read per leverages call (the server's cap) and written per setLeverage call. */
export const READ_CHUNK = 50;
export const WRITE_CHUNK = 20;
/** Rows drawn at once; a search narrows the rest. */
export const SHOWN_ROWS = 100;

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Pairs of `shown` whose leverage is still to read: not known, not asked for
 * already (a pair the exchange answered nothing for is not asked again), no
 * repeats, at most `limit` (the React widget's rule).
 */
export function pickMissing(shown: readonly string[], known: ReadonlySet<string>, asked: ReadonlySet<string>, limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of shown) {
    if (out.length >= limit) break;
    if (!s || seen.has(s)) continue;
    seen.add(s);
    if (!known.has(s) && !asked.has(s)) out.push(s);
  }
  return out;
}

/** Pairs whose symbol holds the search, in name order. */
export function filterMarkets(markets: readonly LeverageMarket[], search: string): LeverageMarket[] {
  const q = search.trim().toUpperCase();
  return q ? markets.filter((m) => m.symbol.toUpperCase().includes(q)) : [...markets];
}

const x = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(2)}×`;

/** 10×, or L 10× / S 5× in hedge mode; null when unknown. */
export function leverageText(s: LeverageSetting | undefined): string | null {
  if (!s) return null;
  if (s.leverage !== null) return x(s.leverage);
  if (s.long_leverage !== null && s.short_leverage !== null) return s.long_leverage === s.short_leverage ? x(s.long_leverage) : `L ${x(s.long_leverage)} / S ${x(s.short_leverage)}`;
  const one = s.long_leverage ?? s.short_leverage;
  return one === null ? null : x(one);
}

/** A typed leverage: a whole or decimal number from 1. */
export function parseLeverage(text: string): number | null {
  const n = Number(text.trim().replace(',', '.'));
  return Number.isFinite(n) && n >= 1 && n <= 1000 ? n : null;
}

export interface RunSummary {
  set: number;
  unchanged: number;
  failed: LeverageResult[];
}

export function summarize(results: readonly LeverageResult[]): RunSummary {
  return {
    set: results.filter((r) => r.success && !r.unchanged).length,
    unchanged: results.filter((r) => r.success && r.unchanged).length,
    failed: results.filter((r) => !r.success),
  };
}

/** Leverage groups of the summary (the React buckets). */
export const BUCKETS = [
  { label: '1×', below: 2, color: '#6B7280' },
  { label: '2–5×', below: 6, color: '#10B981' },
  { label: '6–10×', below: 11, color: '#3B82F6' },
  { label: '11–20×', below: 21, color: '#F59E0B' },
  { label: '21–50×', below: 51, color: '#F97316' },
  { label: '50×+', below: Number.POSITIVE_INFINITY, color: '#EF4444' },
] as const;

/** The highest leverage of a setting (one-way or either side of a hedge). */
const levelOf = (s: LeverageSetting) => Math.max(s.leverage ?? 0, s.long_leverage ?? 0, s.short_leverage ?? 0);

/** How many known settings fall in each group; a fractional leverage goes with the whole number below it (5.5× to 2–5×; React put it in 50×+). */
export function distribution(settings: Iterable<LeverageSetting>): { label: string; color: string; count: number }[] {
  const counts: number[] = BUCKETS.map(() => 0);
  for (const s of settings) {
    const level = levelOf(s);
    if (!(level >= 1)) continue;
    const i = BUCKETS.findIndex((b) => level < b.below);
    counts[i] = (counts[i] ?? 0) + 1;
  }
  return BUCKETS.map((b, i) => ({ label: b.label, color: b.color, count: counts[i] ?? 0 })).filter((b) => b.count > 0);
}
