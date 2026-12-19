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
 * different instant on every machine, so a frozen demo would not repeat, and it
 * rolls impossible dates over (February 30 becomes March 2). The groups are year,
 * month, day, hour, minute, second, fraction of a second (up to microseconds)
 * and zone.
 */
const ISO_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2}))?$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * Parse a clock setting: an ISO 8601 time with a zone ("2026-12-01T12:00:00Z",
 * microseconds kept) or an integer count of microseconds. Returns null for an
 * empty value and throws on anything else, a date that is not on the calendar too.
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
  const part = (i: number): number => Number(iso[i] ?? 0);
  const year = part(1);
  const month = part(2);
  const day = part(3);
  const hour = part(4);
  const minute = part(5);
  const second = part(6);
  const fraction = iso[7] ?? '';
  const zone = iso[8] ?? 'Z';
  const zoneHours = zone === 'Z' ? 0 : Number(zone.slice(1, 3));
  const zoneMinutes = zone === 'Z' ? 0 : Number(zone.slice(4, 6));
  // Years before 1970 are refused anyway; checking them here also keeps Date.UTC off its 0-99 → 1900s rule.
  const dateOk = year >= 1970 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
  const timeOk = hour <= 23 && minute <= 59 && second <= 59 && zoneHours <= 23 && zoneMinutes <= 59;
  if (!dateOk || !timeOk) throw new RangeError(`not a calendar time from 1970 on: ${text}`);
  const offsetMs = (zone.startsWith('-') ? -1 : 1) * (zoneHours * 60 + zoneMinutes) * 60_000;
  const ms = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMs;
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
