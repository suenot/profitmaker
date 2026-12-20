import type { FuturesStats, FuturesStatsSection } from '@profitmaker/types/contract';

/** Pure helpers of the Futures Stats widget (React: futuresStats.ts). Times are µs. */

/** Funding and open interest move slowly; 15 s keeps the tile fresh without hammering the exchange. */
export const FUTURES_STATS_REFRESH_MS = 15_000;

const DASH = '—';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function formatSignedPercent(value: number | undefined, digits = 2): string {
  if (!isNum(value)) return DASH;
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(digits)}%`;
}

/** Funding rate as a fraction (0.0001) shown in percent per interval: +0.0100%. */
export function formatFundingRate(rate: number | undefined): string {
  return isNum(rate) ? formatSignedPercent(rate * 100, 4) : DASH;
}

/** Simple (not compounded) yearly rate in percent; undefined without a known interval. */
export function annualizedFundingPercent(rate: number | undefined, intervalHours: number | undefined): number | undefined {
  if (!isNum(rate) || !isNum(intervalHours) || intervalHours <= 0) return undefined;
  return rate * 100 * (24 / intervalHours) * 365;
}

/** Mark over index in percent: how far the contract trades from spot. */
export function basisPercent(mark: number | undefined, index: number | undefined): number | undefined {
  if (!isNum(mark) || !isNum(index) || index === 0) return undefined;
  return ((mark - index) / index) * 100;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Time left until `targetUs`: 05:27:03 under two days, 12d 4h beyond. */
export function formatCountdown(targetUs: number | undefined, nowUs: number): string {
  if (!isNum(targetUs)) return DASH;
  const left = Math.floor((targetUs - nowUs) / 1_000_000);
  if (left <= 0) return 'settling';
  const days = Math.floor(left / 86_400);
  const hours = Math.floor((left % 86_400) / 3600);
  if (days >= 2) return `${days}d ${hours}h`;
  const h = Math.floor(left / 3600);
  return `${pad(h)}:${pad(Math.floor((left % 3600) / 60))}:${pad(left % 60)}`;
}

/** 4.91B, 110.36K, 812.5: volume and open interest. */
export function formatCompact(value: number | undefined): string {
  if (!isNum(value)) return DASH;
  const abs = Math.abs(value);
  for (const [unit, size] of [['T', 1e12], ['B', 1e9], ['M', 1e6], ['K', 1e3]] as const) {
    if (abs >= size) return `${(value / size).toFixed(2)}${unit}`;
  }
  return abs >= 100 ? value.toFixed(0) : value.toFixed(abs >= 1 ? 2 : 4);
}

/**
 * Open interest in units a trader reads: base coins for a linear contract
 * (contracts × contract size), contracts for an inverse one (each is a fixed
 * quote amount, so coins would depend on price).
 */
export function openInterestUnits(stats: FuturesStats): { amount: number; unit: string } | undefined {
  if (!isNum(stats.open_interest)) return undefined;
  if (stats.linear === false) return { amount: stats.open_interest, unit: 'contracts' };
  if (stats.linear === true && stats.base) {
    return { amount: stats.open_interest * (isNum(stats.contract_size) ? stats.contract_size : 1), unit: stats.base };
  }
  return { amount: stats.open_interest, unit: 'contracts' };
}

export function formatAge(asOfUs: number | undefined, nowUs: number): string {
  if (!isNum(asOfUs)) return '';
  const s = Math.max(0, Math.floor((nowUs - asOfUs) / 1_000_000));
  if (s < 5) return 'updated just now';
  if (s < 60) return `updated ${s}s ago`;
  return `updated ${Math.floor(s / 60)}m ago`;
}

/** Why a section is empty, or undefined when it has data. */
export function sectionNote(stats: FuturesStats, section: FuturesStatsSection, exchange: string): string | undefined {
  if (stats.unsupported.includes(section)) return `Not offered by ${exchange}`;
  if (stats.failed.includes(section)) return 'Failed to load, retrying';
  return undefined;
}

/** The price colors of the terminal for a signed value; none for zero or no value. */
export function signClass(value: number | undefined): string {
  return !isNum(value) || value === 0 ? '' : value > 0 ? 'pm-up-text' : 'pm-down-text';
}

/** The message of a failed request. */
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
