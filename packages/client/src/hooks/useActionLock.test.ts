import { describe, expect, it } from 'vitest';
import { createActionLock } from './useActionLock';

describe('createActionLock', () => {
  it('lets only the first of two same-tick actions run', () => {
    const lock = createActionLock();
    expect(lock.tryAcquire()).toBe(true);
    // Second keydown of a held key arrives before the first order resolves.
    expect(lock.tryAcquire()).toBe(false);
    expect(lock.held).toBe(true);
  });

  it('accepts the next action after release', () => {
    const lock = createActionLock();
    lock.tryAcquire();
    lock.release();
    expect(lock.held).toBe(false);
    expect(lock.tryAcquire()).toBe(true);
  });

  it('places one order when the same action fires twice concurrently', async () => {
    const lock = createActionLock();
    let orders = 0;
    const place = async () => {
      if (!lock.tryAcquire()) return;
      try {
        orders += 1;
        await new Promise((r) => setTimeout(r, 5));
      } finally {
        lock.release();
      }
    };
    await Promise.all([place(), place(), place()]);
    expect(orders).toBe(1);
    await place();
    expect(orders).toBe(2);
  });
});
