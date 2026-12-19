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
