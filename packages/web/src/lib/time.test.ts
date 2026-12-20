import { describe, expect, it } from 'vitest';
import { formatClock, formatDay, formatDayBefore, formatDurationUs, formatHourMinute, tzOffsetHours, usFromLegacyTime, usFromMs } from './time';

describe('time', () => {
  const ts = Date.UTC(2026, 11, 19, 10, 5, 7, 123) * 1000 + 456; // .123456

  it('shows the digits the source measured, in µs by default', () => {
    expect(formatClock(ts)).toBe('10:05:07.123456');
    expect(formatClock(ts, { unit: 'ms' })).toBe('10:05:07.123');
    expect(formatClock(usFromMs(Date.UTC(2026, 0, 1, 0, 0, 0, 5)), { precision: 'ms' })).toBe('00:00:00.005');
    expect(formatClock(ts, { precision: 's' })).toBe('10:05:07');
  });

  it('moves the clock to the chosen zone', () => {
    expect(formatClock(ts, { tz: 'utc+3' })).toBe('13:05:07.123456');
    expect(formatClock(ts, { tz: 'utc+5.5' })).toBe('15:35:07.123456');
    expect(formatClock(ts, { tz: 'utc-8' })).toBe('02:05:07.123456');
    expect(tzOffsetHours('nonsense')).toBe(0);
  });

  it('formats durations without invented digits', () => {
    expect(formatDurationUs(12345, 'us')).toBe('12,345 µs');
    expect(formatDurationUs(12345, 'ms')).toBe('12.3 ms');
    expect(formatDurationUs(250_000, 'ms')).toBe('250 ms');
  });

  it('gives the hour, minute and day in the terminal zone', () => {
    const late = Date.UTC(2026, 11, 26, 22, 30) * 1000;
    expect(formatHourMinute(late, 'utc')).toBe('22:30');
    expect(formatHourMinute(late, 'utc+3')).toBe('01:30');
    expect(formatDay(late, 'utc')).toBe('Dec 26, 2026');
    expect(formatDay(late, 'utc+3')).toBe('Dec 27, 2026');
    expect(formatDay(late, 'utc-8')).toBe('Dec 26, 2026');
  });

  it('reads legacy times as whole ms', () => {
    expect(usFromLegacyTime('2026-12-01T10:00:00.123Z')).toBe(Date.UTC(2026, 11, 1, 10, 0, 0, 123) * 1000);
    expect(usFromLegacyTime('not a time')).toBeUndefined();
  });
});

describe('formatDayBefore', () => {
  it('names the calendar day before, in the zone', () => {
    const us = (iso: string) => Date.parse(iso) * 1000;
    expect(formatDayBefore(us('2026-03-01T10:00:00Z'), 'utc')).toBe('Feb 28, 2026');
    expect(formatDayBefore(us('2026-01-01T00:30:00Z'), 'utc')).toBe('Dec 31, 2025');
    // 22:30 UTC is already the next day at UTC+3.
    expect(formatDayBefore(us('2026-12-20T22:30:00Z'), 'utc+3')).toBe('Dec 20, 2026');
  });
});
