import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ccxt from 'ccxt';
import type { Order } from '@profitmaker/types/contract';
import { ContractError } from './errors';
import { LOOKUP_TIMES, placeAndFind } from './orderLookup';

/** An order without an answer is looked for on the exchange (#356). */

const ORDER = { id: '1', client_order_id: 'abc', status: 'open' } as Order;
const timeout = () => new ccxt.RequestTimeout('timed out');
const later = <T>(ms: number, settle: () => T | Promise<T>) => () => new Promise<T>((resolve) => setTimeout(() => resolve(settle()), ms));
const fails = (ms: number, error: unknown) => later<Order>(ms, () => Promise.reject(error));

/** The result, and when it came. */
function watch(promise: Promise<Order>) {
  const start = Date.now();
  const seen: { order?: Order; error?: unknown; ms?: number } = {};
  promise.then(
    (order) => Object.assign(seen, { order, ms: Date.now() - start }),
    (error: unknown) => Object.assign(seen, { error, ms: Date.now() - start }),
  );
  return seen;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('placeAndFind', () => {
  it('gives the answer of the exchange and never looks when it comes in time', async () => {
    const find = vi.fn(async () => null);
    const seen = watch(placeAndFind(later(1_000, () => ORDER), find));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual({ order: ORDER, ms: 1_000 });
    expect(find).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('finds the order while the exchange is still silent, before the page gives up at 15 s', async () => {
    const find = vi.fn(async () => (find.mock.calls.length > 1 ? ORDER : null));
    const seen = watch(placeAndFind(fails(30_000, timeout()), find));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(seen.order).toBe(ORDER);
    expect(seen.ms).toBe(LOOKUP_TIMES.quietMs + LOOKUP_TIMES.pauseMs);
    // The request that is still out may fail later: nobody waits for it.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(find).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('looks at once when the request fails, and says so when the order is not there', async () => {
    const find = vi.fn(async () => null);
    const seen = watch(placeAndFind(fails(500, timeout()), find));
    await vi.advanceTimersByTimeAsync(501);
    expect(find).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen.ms).toBe(500 + LOOKUP_TIMES.afterFailureMs);
    expect(seen.error).toBeInstanceOf(ContractError);
    expect((seen.error as ContractError).body).toMatchObject({ code: 'TIMEOUT', retryable: false, outcome: 'unknown' });
    expect((seen.error as ContractError).body.message).toContain('The server looked for the order there and did not find it.');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not claim to have looked when no look got through', async () => {
    const error = timeout();
    const seen = watch(placeAndFind(fails(500, error), () => Promise.reject(timeout())));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen.error).toBe(error);
  });

  it('does not wait for a look that hangs', async () => {
    const seen = watch(placeAndFind(fails(500, timeout()), () => new Promise(() => undefined)));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen.ms).toBe(500 + LOOKUP_TIMES.afterFailureMs);
  });

  it('passes a clear refusal on at once, also after it began to look', async () => {
    const refusal = new ccxt.InsufficientFunds('poor');
    const find = vi.fn(async () => null);
    const early = watch(placeAndFind(fails(100, refusal), find));
    await vi.advanceTimersByTimeAsync(101);
    expect(early.error).toBe(refusal);
    expect(find).not.toHaveBeenCalled();
    const late = watch(placeAndFind(fails(7_000, refusal), find));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(late).toEqual({ error: refusal, ms: 7_000 });
  });

  it('runs one look at a time', async () => {
    let open = 0;
    let most = 0;
    const find = async () => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      open--;
      return null;
    };
    watch(placeAndFind(fails(6_000, timeout()), find));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(most).toBe(1);
  });

  it('only sends the order where it cannot be looked up, and stops when sending throws', async () => {
    const error = timeout();
    const plain = watch(placeAndFind(fails(100, error), null));
    await vi.advanceTimersByTimeAsync(101);
    expect(plain).toEqual({ error, ms: 100 });
    const refusal = new ccxt.BadRequest('no');
    const thrown = watch(placeAndFind(() => { throw refusal; }, async () => null));
    await vi.advanceTimersByTimeAsync(1);
    expect(thrown.error).toBe(refusal);
    expect(vi.getTimerCount()).toBe(0);
  });
});
