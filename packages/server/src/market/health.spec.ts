import { describe, expect, it } from 'vitest';
import { COOLDOWN_BASE_MS, COOLDOWN_MAX_MS, HealthTracker } from './health';

function tracker() {
  let now = 1_000_000;
  return { h: new HealthTracker(() => now), advance: (ms: number) => (now += ms) };
}

describe('HealthTracker', () => {
  it('ok, then degraded, then down after three failures', () => {
    const { h } = tracker();
    expect(h.of('ccxt', 'binance').status).toBe('ok');
    h.failure('ccxt', 'binance', 'TIMEOUT');
    expect(h.of('ccxt', 'binance').status).toBe('degraded');
    h.failure('ccxt', 'binance', 'TIMEOUT');
    expect(h.isDown('ccxt', 'binance')).toBe(false);
    h.failure('ccxt', 'binance', 'TIMEOUT');
    expect(h.isDown('ccxt', 'binance')).toBe(true);
    expect(h.of('ccxt', 'binance')).toMatchObject({ status: 'down', consecutive_failures: 3, last_error: 'TIMEOUT' });
  });

  it('the cooldown doubles per further failure up to the cap, then the provider is tried again', () => {
    const { h, advance } = tracker();
    for (let i = 0; i < 3; i++) h.failure('p', 'x', 'e');
    advance(COOLDOWN_BASE_MS - 1);
    expect(h.isDown('p', 'x')).toBe(true);
    advance(1);
    expect(h.isDown('p', 'x')).toBe(false);
    h.failure('p', 'x', 'e');
    advance(2 * COOLDOWN_BASE_MS - 1);
    expect(h.isDown('p', 'x')).toBe(true);
    for (let i = 0; i < 20; i++) h.failure('p', 'x', 'e');
    advance(COOLDOWN_MAX_MS);
    expect(h.isDown('p', 'x')).toBe(false);
  });

  it('a success resets the provider; exchanges are tracked apart', () => {
    const { h } = tracker();
    for (let i = 0; i < 3; i++) h.failure('ccxt', 'binance', 'e');
    expect(h.isDown('ccxt', 'bybit')).toBe(false);
    h.success('ccxt', 'binance');
    expect(h.of('ccxt', 'binance')).toMatchObject({ status: 'ok', consecutive_failures: 0, retry_at_ts_us: null });
  });

  it('summary: worst status, latest error, soonest retry', () => {
    const { h, advance } = tracker();
    h.success('ccxt', 'bybit');
    for (let i = 0; i < 3; i++) h.failure('ccxt', 'binance', 'TIMEOUT');
    advance(10);
    h.failure('ccxt', 'okx', 'RATE_LIMITED');
    const s = h.summary('ccxt');
    expect(s.status).toBe('down');
    expect(s.last_error).toBe('RATE_LIMITED');
    expect(s.consecutive_failures).toBe(3);
    expect(s.retry_at_ts_us).not.toBeNull();
    expect(h.summary('other').status).toBe('ok');
  });
});
