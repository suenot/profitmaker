import { expect, test } from 'bun:test';
import { frozenClock, isoFromUs, parseClockSetting, realClock } from '../src/clock';
import { fnv1a } from '../src/rng';
import { NOW } from './helpers';

test('clock settings parse ISO time and integer microseconds', () => {
  expect(parseClockSetting('2026-12-18T12:00:00Z')).toBe(NOW);
  expect(parseClockSetting(String(NOW))).toBe(NOW);
  expect(parseClockSetting('')).toBeNull();
  expect(() => parseClockSetting('soon')).toThrow(RangeError);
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
