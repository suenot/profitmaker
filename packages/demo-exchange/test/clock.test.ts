import { expect, test } from 'bun:test';
import { frozenClock, isoFromUs, parseClockSetting, realClock } from '../src/clock';
import { fnv1a } from '../src/rng';
import { NOW } from './helpers';

test('clock settings parse ISO time and integer microseconds', () => {
  expect(parseClockSetting('2026-12-18T12:00:00Z')).toBe(NOW);
  expect(parseClockSetting(String(NOW))).toBe(NOW);
  expect(parseClockSetting('')).toBeNull();
  expect(() => parseClockSetting('soon')).toThrow(RangeError);
});

test('clock settings keep microseconds and refuse times without a zone', () => {
  expect(parseClockSetting('2026-12-18T12:00:00.123456Z')).toBe(NOW + 123_456);
  expect(parseClockSetting('2026-12-18T12:00:00.5Z')).toBe(NOW + 500_000);
  expect(parseClockSetting('2026-12-18T15:00:00+03:00')).toBe(NOW);
  expect(parseClockSetting('2026-12-18T12:00Z')).toBe(NOW);
  expect(parseClockSetting('2026-12-18')).toBe(NOW - 12 * 3_600_000_000);
  // Date.parse reads these in local time or as odd dates; the setting refuses them.
  for (const text of ['2026-12-18 12:00', '2026-12-18T12:00:00', '-5', '5.5', 'Dec 18 2026', '2026-12-18T12:00:00.1234567Z']) {
    expect(() => parseClockSetting(text)).toThrow(RangeError);
  }
  expect(() => parseClockSetting('2026-13-01T00:00:00Z')).toThrow(RangeError);
  expect(() => parseClockSetting('1969-12-31T23:59:59Z')).toThrow(RangeError);
  expect(isoFromUs(NOW)).toBe('2026-12-18T12:00:00.000Z');
});

test('clocks', () => {
  const clock = frozenClock(NOW);
  expect(clock.nowUs()).toBe(NOW);
  expect(clock.frozen).toBe(true);
  const real = realClock();
  expect(real.frozen).toBe(false);
  expect(Math.abs(real.nowUs() - Date.now() * 1000)).toBeLessThan(5_000_000);
});

test('the hash is FNV-1a', () => {
  expect(fnv1a('')).toBe(0x811c9dc5);
  expect(fnv1a('a')).toBe(0xe40c292c);
});

test('clock settings refuse dates and times that are not on the calendar', () => {
  for (const bad of [
    '2026-02-30T12:00:00Z',
    '2026-02-29',
    '2026-04-31',
    '2100-02-29',
    '2026-00-10',
    '2026-12-00',
    '2026-12-18T24:00:00Z',
    '2026-12-18T12:60:00Z',
    '2026-12-18T12:00:60Z',
    '2026-12-18T12:00:00+24:00',
    '2026-12-18T12:00:00+03:60',
    '0099-01-01',
  ]) {
    expect(() => parseClockSetting(bad)).toThrow(RangeError);
  }
  expect(parseClockSetting('2024-02-29T00:00:00Z')).toBe(Date.UTC(2024, 1, 29) * 1000);
  expect(parseClockSetting('2000-02-29')).toBe(Date.UTC(2000, 1, 29) * 1000);
  expect(parseClockSetting('2026-12-18T17:30:00+05:30')).toBe(NOW);
  expect(parseClockSetting('2026-12-18T09:00:00.000001-03:00')).toBe(NOW + 1);
});
