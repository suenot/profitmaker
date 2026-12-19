import { afterEach, describe, expect, test, vi } from 'vitest';
import { EXPECT_MODE_HEADER } from '@profitmaker/types';
import { expectedServerMode, expectModeHeaders, forgetServerModes, learnServerMode } from './serverMode';

/** A fake fetch that answers /health with `body`. */
const health = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

afterEach(() => forgetServerModes());

describe('server mode (#201)', () => {
  test('learns the mode from /health once per server, keyed without trailing slashes', async () => {
    const fetchImpl = health({ status: 'ok', demo: true });
    expect(await learnServerMode('http://s1:3001/', fetchImpl)).toBe('demo');
    expect(fetchImpl).toHaveBeenCalledWith('http://s1:3001/health', expect.anything());
    expect(await learnServerMode('http://s1:3001', fetchImpl)).toBe('demo');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(expectedServerMode('http://s1:3001//')).toBe('demo');
    expect(expectModeHeaders('http://s1:3001')).toEqual({ [EXPECT_MODE_HEADER]: 'demo' });
  });

  test('keeps the first answer: a server restarted in the other mode does not change the page', async () => {
    expect(await learnServerMode('http://s1', health({ demo: false }))).toBe('live');
    expect(await learnServerMode('http://s1', health({ demo: true }))).toBe('live');
    expect(expectModeHeaders('http://s1')).toEqual({ [EXPECT_MODE_HEADER]: 'live' });
  });

  test('sends no header to a server too old to report its mode, and does not ask it again', async () => {
    const fetchImpl = health({ status: 'ok' });
    expect(await learnServerMode('http://old', fetchImpl)).toBeNull();
    expect(await learnServerMode('http://old', fetchImpl)).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(expectModeHeaders('http://old')).toEqual({});
  });

  test('asks again after a probe that failed', async () => {
    const down = vi.fn(async (): Promise<Response> => {
      throw new TypeError('network down');
    });
    expect(await learnServerMode('http://s2', down)).toBeNull();
    expect(await learnServerMode('http://s2', health({ error: 'starting' }, 503))).toBeNull();
    expect(expectedServerMode('http://s2')).toBeNull();
    expect(await learnServerMode('http://s2', health({ demo: true }))).toBe('demo');
  });

  test('runs one probe at a time per server', async () => {
    let answer: (response: Response) => void = () => {};
    const slow = vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const first = learnServerMode('http://s3', slow);
    const second = learnServerMode('http://s3', slow);
    answer(new Response(JSON.stringify({ demo: true })));
    expect(await first).toBe('demo');
    expect(await second).toBe('demo');
    expect(slow).toHaveBeenCalledTimes(1);
  });
});
