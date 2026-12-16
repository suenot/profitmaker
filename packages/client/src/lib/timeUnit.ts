import { useCallback, useSyncExternalStore } from 'react';

/**
 * Duration display unit (trading rule: µs by default, ms on request), kept per
 * viewer in localStorage and shared by every view that shows durations.
 */
export type TimeUnit = 'us' | 'ms';

const KEY = 'profitmaker.timeUnit';
const listeners = new Set<() => void>();

const read = (): TimeUnit => {
  try {
    return localStorage.getItem(KEY) === 'ms' ? 'ms' : 'us';
  } catch {
    return 'us';
  }
};

let current: TimeUnit | null = null;

export const getTimeUnit = (): TimeUnit => (current ??= read());

export const setTimeUnit = (unit: TimeUnit): void => {
  current = unit;
  try {
    localStorage.setItem(KEY, unit);
  } catch {
    // storage blocked: the choice lasts for this page only
  }
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useTimeUnit = (): [TimeUnit, (unit: TimeUnit) => void] => {
  const unit = useSyncExternalStore(subscribe, getTimeUnit, getTimeUnit);
  return [unit, useCallback((next: TimeUnit) => setTimeUnit(next), [])];
};

const groupUs = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/**
 * "12,345 µs" or "12.3 ms". The ms form drops digits (one decimal under 100 ms,
 * none above); neither form adds digits the integer µs value does not have.
 */
export const formatDurationUs = (us: number, unit: TimeUnit): string => {
  if (unit === 'us') return `${groupUs.format(Math.round(us))} µs`;
  const ms = us / 1_000;
  return `${ms.toFixed(ms < 100 ? 1 : 0)} ms`;
};
