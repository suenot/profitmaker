import { expect } from 'bun:test';
import { frozenClock } from '../src/clock';
import { DemoExchangeError, type DemoErrorName } from '../src/errors';
import type { MarketData } from '../src/market-data';
import { DemoVenue } from '../src/venue';

/** 2026-12-18 12:00 UTC in microseconds. */
export const NOW = Date.UTC(2026, 11, 18, 12) * 1000;

export function expectError(run: () => unknown, name: DemoErrorName): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DemoExchangeError);
  expect((caught as DemoExchangeError).name).toBe(name);
}

/** Checks a number within a relative tolerance (absolute below 1). */
export function near(actual: number, expected: number, relative = 1e-9): void {
  const tolerance = relative * Math.max(1, Math.abs(expected));
  if (!(Math.abs(actual - expected) <= tolerance)) {
    throw new Error('expected ' + actual + ' to be within ' + tolerance + ' of ' + expected);
  }
}

export function feed(seed = 42, exchange = 'binance', at = NOW): MarketData {
  return new DemoVenue({ seed, clock: frozenClock(at), history: false }).marketData(exchange);
}
