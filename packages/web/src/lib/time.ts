import type { TsUs } from '@profitmaker/types/contract';

/**
 * Time in the terminal is integer microseconds since the epoch (`*_ts_us`,
 * the contract's TsUs). The browser clock has millisecond precision, so a
 * time read from it is a whole number of milliseconds written in µs: no
 * invented digits.
 */
export type { TsUs };
export const US_PER_MS = 1000;

/** A whole number of µs as TsUs; only for values already in µs. */
export const asUs = (us: number): TsUs => Math.trunc(us) as TsUs;

export function nowUs(): TsUs {
  return asUs(Date.now() * US_PER_MS);
}

export function usFromMs(ms: number): TsUs {
  return asUs(Math.round(ms) * US_PER_MS);
}

export function msFromUs(us: number): number {
  return Math.floor(us / US_PER_MS);
}

export type TimeUnit = 'us' | 'ms';

const groupUs = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/**
 * A duration: "12,345 µs" or "12.3 ms" (one decimal under 100 ms, none
 * above). Neither form adds digits the integer µs value does not have.
 */
export function formatDurationUs(us: number, unit: TimeUnit): string {
  if (unit === 'us') return `${groupUs.format(Math.round(us))} µs`;
  const ms = us / US_PER_MS;
  return `${ms.toFixed(ms < 100 ? 1 : 0)} ms`;
}

/** Offset in hours for a time zone choice; null is the browser's own zone. */
export function tzOffsetHours(tz: string, at: Date = new Date()): number {
  if (tz === 'utc') return 0;
  if (tz === 'local') return -at.getTimezoneOffset() / 60;
  const m = /^utc([+-]\d+(?:\.\d+)?)$/.exec(tz);
  return m ? Number(m[1]) : 0;
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** A Date whose UTC fields read the wall clock of a time zone choice at that moment. */
function wallClock(tsUs: number, tz: string): Date {
  const ms = Math.floor(tsUs / US_PER_MS);
  return new Date(ms + tzOffsetHours(tz, new Date(ms)) * 3_600_000);
}

/** HH:MM of a timestamp in a time zone. */
export function formatHourMinute(tsUs: number, tz: string): string {
  const d = wallClock(tsUs, tz);
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

/** The day of a timestamp in a time zone: Dec 26, 2026. */
export function formatDay(tsUs: number, tz: string): string {
  return wallClock(tsUs, tz).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** The calendar day before the day of a timestamp in a time zone (Dec 25, 2026), whatever the length of that day. */
export function formatDayBefore(tsUs: number, tz: string): string {
  const d = wallClock(tsUs, tz);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - 1)).toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Wall time of a timestamp in a time zone: HH:MM:SS with the fraction the
 * source measured: six digits for µs, three for ms, none when asked. A time
 * measured in ms is never shown with µs digits.
 */
export function formatClock(tsUs: number, opts: { tz?: string; precision?: 'us' | 'ms' | 's'; unit?: TimeUnit } = {}): string {
  const precision = opts.precision ?? 'us';
  const shownUs = precision === 'us' && opts.unit !== 'ms';
  const shifted = wallClock(tsUs, opts.tz ?? 'utc');
  const hms = `${p2(shifted.getUTCHours())}:${p2(shifted.getUTCMinutes())}:${p2(shifted.getUTCSeconds())}`;
  if (precision === 's') return hms;
  const subUs = ((tsUs % 1_000_000) + 1_000_000) % 1_000_000;
  return shownUs ? `${hms}.${String(subUs).padStart(6, '0')}` : `${hms}.${String(Math.floor(subUs / 1000)).padStart(3, '0')}`;
}

/** An ISO string, epoch ms or a Date as µs; undefined when it is not a time. */
export function usFromLegacyTime(value: unknown): TsUs | undefined {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? usFromMs(value.getTime()) : undefined;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? usFromMs(ms) : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return usFromMs(value);
  return undefined;
}
