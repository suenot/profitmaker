import { describe, expect, it } from 'vitest';
import { FailureLimiter, clientIp } from './loginThrottle';

const policy = { maxFailures: 3, windowMs: 1_000, lockMs: 5_000 };

describe('FailureLimiter', () => {
  it('locks a key at the failure threshold for lockMs', () => {
    const l = new FailureLimiter(policy);
    l.recordFailure('a', 0);
    l.recordFailure('a', 10);
    expect(l.lockedFor('a', 20)).toBe(0);
    l.recordFailure('a', 20);
    expect(l.lockedFor('a', 20)).toBe(5_000);
    expect(l.lockedFor('a', 4_020)).toBe(1_000);
    expect(l.lockedFor('a', 5_020)).toBe(0);
    expect(l.size).toBe(0); // a finished lock is dropped on read
  });

  it('starts a new window once the old one has passed', () => {
    const l = new FailureLimiter(policy);
    l.recordFailure('a', 0);
    l.recordFailure('a', 10);
    l.recordFailure('a', 1_500); // window 0..1000 is over: count restarts at 1
    l.recordFailure('a', 1_600);
    expect(l.lockedFor('a', 1_700)).toBe(0);
  });

  it('reset clears the counter', () => {
    const l = new FailureLimiter(policy);
    l.recordFailure('a', 0);
    l.recordFailure('a', 1);
    l.reset('a');
    l.recordFailure('a', 2);
    l.recordFailure('a', 3);
    expect(l.lockedFor('a', 4)).toBe(0);
  });

  it('forgive takes one failure back, and the lock it caused', () => {
    const l = new FailureLimiter(policy);
    for (let i = 0; i < 3; i++) l.recordFailure('a', 0);
    l.forgive('a');
    expect(l.lockedFor('a', 1)).toBe(0);
    l.recordFailure('a', 2);
    expect(l.lockedFor('a', 2)).toBe(5_000);
    l.recordFailure('b', 0);
    l.forgive('b');
    l.forgive('b');
    expect(l.size).toBe(1);
  });

  it('sweep drops finished windows and locks only', () => {
    const l = new FailureLimiter(policy);
    l.recordFailure('old', 0);
    for (let i = 0; i < 3; i++) l.recordFailure('locked', 0);
    l.recordFailure('fresh', 1_900);
    expect(l.sweep(2_000)).toBe(1); // 'old' window ended; 'locked' runs to 5000
    expect(l.size).toBe(2);
    expect(l.sweep(6_000)).toBe(2);
  });

  it('caps the number of tracked keys, evicting the oldest', () => {
    const l = new FailureLimiter(policy, 3);
    for (const k of ['a', 'b', 'c', 'd']) l.recordFailure(k, 0);
    expect(l.size).toBe(3);
    l.recordFailure('a', 1);
    l.recordFailure('a', 2);
    expect(l.lockedFor('a', 3)).toBe(0); // 'a' was evicted, so it has 2 failures, not 3
  });
});

describe('clientIp', () => {
  const req = (headers: Record<string, string>) => new Request('http://x/', { headers });

  it('uses a public peer address and ignores forged headers', () => {
    expect(clientIp(req({ 'x-real-ip': '1.1.1.1' }), '203.0.113.7')).toBe('203.0.113.7');
  });

  it('trusts X-Real-IP from a private proxy peer', () => {
    expect(clientIp(req({ 'x-real-ip': '198.51.100.4' }), '172.18.0.5')).toBe('198.51.100.4');
    expect(clientIp(req({ 'x-real-ip': '198.51.100.4' }), '::ffff:10.0.0.2')).toBe('198.51.100.4');
  });

  it('falls back to the first X-Forwarded-For hop, then the peer', () => {
    expect(clientIp(req({ 'x-forwarded-for': '198.51.100.9, 172.18.0.1' }), '127.0.0.1')).toBe('198.51.100.9');
    expect(clientIp(req({}), '127.0.0.1')).toBe('127.0.0.1');
    expect(clientIp(req({}), undefined)).toBe('unknown');
  });
});
