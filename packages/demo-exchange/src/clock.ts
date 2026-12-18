/** Time source of the demo venue. All times are integer microseconds since the Unix epoch. */
export interface DemoClock {
  nowUs(): number;
  /** A frozen clock never moves: REST answers repeat exactly, streams run on virtual time. */
  readonly frozen: boolean;
}

export const US_PER_MS = 1_000;
export const US_PER_SECOND = 1_000_000;
export const US_PER_MINUTE = 60 * US_PER_SECOND;
export const US_PER_HOUR = 60 * US_PER_MINUTE;
export const US_PER_DAY = 24 * US_PER_HOUR;

/** Wall clock with microsecond resolution (performance.now), not Date.now's whole milliseconds. */
export function realClock(): DemoClock {
  return {
    frozen: false,
    nowUs: () => Math.floor((performance.timeOrigin + performance.now()) * US_PER_MS),
  };
}

export function frozenClock(atUs: number): DemoClock {
  if (!Number.isSafeInteger(atUs) || atUs <= 0) throw new RangeError(`frozen clock needs a positive integer µs time, got ${atUs}`);
  return { frozen: true, nowUs: () => atUs };
}

/**
 * Parse a clock setting: an ISO 8601 time ("2026-12-01T12:00:00Z") or an integer
 * count of microseconds. Returns null for an empty value and throws on garbage.
 */
export function parseClockSetting(value: string | undefined | null): number | null {
  const text = value?.trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const us = Number(text);
    if (!Number.isSafeInteger(us) || us <= 0) throw new RangeError(`not a usable µs time: ${text}`);
    return us;
  }
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw new RangeError(`not an ISO time or integer µs: ${text}`);
  return ms * US_PER_MS;
}

export function msFromUs(us: number): number {
  return Math.floor(us / US_PER_MS);
}

export function isoFromUs(us: number): string {
  return new Date(msFromUs(us)).toISOString();
}
