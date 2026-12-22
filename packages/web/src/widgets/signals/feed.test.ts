import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, createSignal, flush } from 'solid-js';
import type { SignalList } from '@profitmaker/types/contract';
import { ApiError } from '../../server/http';
import type { Bus } from '../../sync/bus';
import { SIGNALS_POLL_MS, createSignalsFeed, type SignalsFilter } from './feed';

const list = (from: string): SignalList => ({ signals: [], from, validated_on: 'synthetic' }) as unknown as SignalList;

let dispose: (() => void) | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose?.();
  vi.useRealTimers();
});
const settle = async (ms = 0) => {
  flush();
  await vi.advanceTimersByTimeAsync(ms);
  flush();
};

function start(answer: (input: SignalsFilter) => SignalList | Promise<SignalList>, filter: SignalsFilter | null = { symbol: 'SPY', days: 180 }) {
  const query = vi.fn(async (_name: string, input: SignalsFilter) => answer(input));
  const [f, setFilter] = createSignal<SignalsFilter | null>(filter);
  const feed = createRoot((d) => {
    dispose = d;
    return createSignalsFeed({ query } as unknown as Bus, f);
  });
  return { feed, query, setFilter };
}

describe('signals feed', () => {
  it('asks for the ticker and looks again later', async () => {
    let n = 0;
    const s = start(() => list(`v${++n}`));
    flush();
    expect(s.feed.view().status).toBe('loading');
    await settle();
    expect(s.query).toHaveBeenCalledWith('signals.list', { symbol: 'SPY', days: 180 });
    expect(s.feed.view()).toMatchObject({ status: 'ready', error: null, list: { from: 'v1' } });
    await settle(SIGNALS_POLL_MS);
    expect(s.feed.view().list?.from).toBe('v2');
  });

  it('leaves the ticker out for the whole list, and rests without a filter', async () => {
    const s = start(() => list('a'), { days: 180 });
    await settle();
    expect(s.query).toHaveBeenCalledWith('signals.list', { days: 180 });
    s.setFilter(null);
    await settle(3 * SIGNALS_POLL_MS);
    expect(s.query).toHaveBeenCalledTimes(1);
    expect(s.feed.view()).toEqual({ list: null, status: 'idle', error: null });
  });

  it('drops an answer for a ticker that was left', async () => {
    let release: (l: SignalList) => void = () => undefined;
    const s = start((q) => (q.symbol === 'SPY' ? new Promise((r) => (release = r)) : list('qqq')));
    await settle();
    s.setFilter({ symbol: 'QQQ', days: 180 });
    await settle();
    release(list('spy'));
    await settle();
    expect(s.feed.view().list?.from).toBe('qqq');
  });

  it('keeps what it has when a later read fails, and says why', async () => {
    let fail = false;
    const s = start(() => {
      if (fail) throw new ApiError('UPSTREAM_UNAVAILABLE', 'The signals service cannot be reached.', 502, true);
      return list('a');
    });
    await settle();
    fail = true;
    await settle(SIGNALS_POLL_MS);
    expect(s.feed.view()).toMatchObject({ status: 'ready', error: 'The signals service cannot be reached.', list: { from: 'a' } });
    fail = false;
    s.feed.retry();
    await settle();
    expect(s.feed.view().error).toBeNull();
  });

  it('tells a refusal from a failure', async () => {
    for (const [code, status] of [['NOT_SUPPORTED', 'off'], ['UNAUTHORIZED', 'signed_out'], ['FORBIDDEN', 'denied'], ['TIMEOUT', 'error']] as const) {
      const s = start(() => {
        throw new ApiError(code, 'no', 400, false);
      });
      await settle();
      expect(s.feed.view().status).toBe(status);
      await settle(SIGNALS_POLL_MS);
      // Nobody connects a source while the page is open; a sign-in or a role can change.
      expect(s.query).toHaveBeenCalledTimes(code === 'NOT_SUPPORTED' ? 1 : 2);
      dispose?.();
    }
  });
});
