/** Time source of the demo venue. All times are integer microseconds since the Unix epoch. */
export interface DemoClock {
  nowUs(): number;
  /** A frozen clock never moves: REST answers and streamed snapshots repeat exactly. */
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
 * ISO 8601 with an explicit zone, or a bare date (read as UTC). Date.parse alone
 * would also take local-time forms ("2026-12-01 12:00", "5"), which name a
 * different instant on every machine, so a frozen demo would not repeat.
 * Group 1 is the fraction of a second, up to microseconds.
 */
const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.(\d{1,6}))?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/**
 * Parse a clock setting: an ISO 8601 time with a zone ("2026-12-01T12:00:00Z",
 * microseconds kept) or an integer count of microseconds. Returns null for an
 * empty value and throws on anything else.
 */
export function parseClockSetting(value: string | undefined | null): number | null {
  const text = value?.trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const us = Number(text);
    if (!Number.isSafeInteger(us) || us <= 0) throw new RangeError(`not a usable µs time: ${text}`);
    return us;
  }
  const iso = ISO_TIME_RE.exec(text);
  if (!iso) throw new RangeError(`not an ISO 8601 time with a zone (2026-12-01T12:00:00Z) or integer µs: ${text}`);
  const fraction = iso[1] ?? '';
  // Engines differ on fractions other than 3 digits: parse whole seconds, add the fraction exactly.
  const ms = Date.parse(fraction ? text.replace(`.${fraction}`, '') : text);
  const us = ms * US_PER_MS + Number(fraction.padEnd(6, '0'));
  if (!Number.isSafeInteger(us) || us <= 0) throw new RangeError(`not a usable time: ${text}`);
  return us;
}

export function msFromUs(us: number): number {
  return Math.floor(us / US_PER_MS);
}

export function isoFromUs(us: number): string {
  return new Date(msFromUs(us)).toISOString();
}
