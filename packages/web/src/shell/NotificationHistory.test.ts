import { describe, expect, it } from 'vitest';
import { dayOf } from './NotificationHistory';

const us = (iso: string) => Date.parse(iso) * 1000;

describe('notification day headings', () => {
  it('uses the zone the clocks use, not the browser zone', () => {
    const now = Date.parse('2026-12-19T01:00:00Z');
    expect(dayOf(us('2026-12-18T23:00:00Z'), 'utc', now)).toBe('Yesterday');
    expect(dayOf(us('2026-12-18T23:00:00Z'), 'utc+3', now)).toBe('Today');
    expect(dayOf(us('2026-12-19T00:30:00Z'), 'utc', now)).toBe('Today');
    expect(dayOf(us('2026-12-16T12:00:00Z'), 'utc', now)).toBe('December 16');
    // Yesterday is the calendar day before, also across a month boundary.
    expect(dayOf(us('2026-02-28T12:00:00Z'), 'utc', Date.parse('2026-03-01T00:10:00Z'))).toBe('Yesterday');
  });
});
