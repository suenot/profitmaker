import { afterEach, describe, expect, it, vi } from 'vitest';
import { asUs } from '../lib/time';
import { runCommand } from './commands';
import { request } from './http';
import { createRequestLog, failed, matching, outcomeOf, pathOf, requestLog } from './requestLog';

const target = { baseUrl: () => 'https://server.test/', token: () => 'tok' };

afterEach(() => {
  vi.unstubAllGlobals();
  requestLog.clear();
});

describe('the ring of requests', () => {
  it('keeps the last ones and counts on', () => {
    const log = createRequestLog({ max: 3 });
    for (let i = 1; i <= 5; i++) log.start('GET', `https://s.test/api/${i}`);
    expect(log.entries().map((e) => [e.id, e.path])).toEqual([[3, '/api/3'], [4, '/api/4'], [5, '/api/5']]);
  });

  it('measures a duration by the steady clock, in whole µs', () => {
    let ms = 100;
    const log = createRequestLog({ now: () => asUs(1_700_000_000_123_000), clock: () => ms });
    const finished = log.start('GET', 'https://s.test/api/x');
    const running = log.entries()[0]!;
    expect(running).toMatchObject({ started_us: 1_700_000_000_123_000, duration_us: null, status: null, error: null });
    expect(outcomeOf(running)).toBe('waiting');
    ms = 112.3;
    finished(200, null);
    expect(log.entries()).toHaveLength(1);
    expect(log.entries()[0]).toMatchObject({ id: running.id, duration_us: 12_300, status: 200 });
    // A new object: a list keyed by the entry redraws the row.
    expect(log.entries()[0]).not.toBe(running);
  });

  it('forgets a request that was dropped or cleared before it ended', () => {
    const log = createRequestLog({ max: 1 });
    const first = log.start('GET', 'https://s.test/api/1');
    const second = log.start('GET', 'https://s.test/api/2');
    first(200, null);
    expect(log.entries().map((e) => e.path)).toEqual(['/api/2']);
    log.clear();
    second(200, null);
    expect(log.entries()).toEqual([]);
  });

  it('hides the values of parameters that may be secret', () => {
    expect(pathOf('https://user:pw@s.test/api/x?symbol=BTC%2FUSDT&api_key=abc&api_key=def&accessToken=t')).toBe('/api/x?symbol=BTC%2FUSDT&api_key=hidden&accessToken=hidden');
  });

  it('filters by words of the method, path and outcome', () => {
    const log = createRequestLog();
    log.start('GET', 'https://s.test/api/v2/providers')(200, null);
    log.start('POST', 'https://s.test/api/v2/commands/widgets.update')(404, null);
    log.start('POST', 'https://s.test/api/v2/commands/groups.list')(null, 'timed out');
    const paths = (q: string) => matching(log.entries(), q).map((e) => e.path.split('/').pop());
    expect(paths('')).toHaveLength(3);
    expect(paths('post')).toEqual(['widgets.update', 'groups.list']);
    expect(paths('POST 404')).toEqual(['widgets.update']);
    expect(paths('timed')).toEqual(['groups.list']);
    expect(paths('nothing')).toEqual([]);
  });
});

describe('what a request to the server leaves in the log', () => {
  const last = () => requestLog.entries().at(-1)!;

  it('records the command name and the status, never the input', async () => {
    vi.stubGlobal('fetch', async () => Response.json({}));
    await runCommand(target, 'assetfeed.setKey', { api_key: 'secret-key' }, { carriesSecret: true });
    expect(last()).toMatchObject({ method: 'POST', path: '/api/v2/commands/assetfeed.setKey', status: 200, error: null });
    expect(last().duration_us).toBeGreaterThanOrEqual(0);
    expect(failed(last())).toBe(false);
    expect(JSON.stringify(requestLog.entries())).not.toMatch(/secret-key|tok/);
  });

  it('tells a refusal, a dead server, a bad answer and a cancelled request apart', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ error: 'no' }, { status: 403 }));
    await request(target, 'GET', '/api/x').catch(() => undefined);
    expect([outcomeOf(last()), failed(last())]).toEqual(['403', true]);

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await request(target, 'GET', '/api/x').catch(() => undefined);
    expect(last().status).toBeNull();
    expect([outcomeOf(last()), failed(last())]).toEqual(['no answer', true]);

    vi.stubGlobal('fetch', async () => new Response('<html>', { status: 200 }));
    await request(target, 'GET', '/api/x').catch(() => undefined);
    expect(last().status).toBe(200);
    expect([outcomeOf(last()), failed(last())]).toEqual(['not JSON', true]);

    const hanging = (_: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    vi.stubGlobal('fetch', hanging);
    await request(target, 'GET', '/api/x', undefined, { timeoutMs: 5 }).catch(() => undefined);
    expect([outcomeOf(last()), failed(last())]).toEqual(['timed out', true]);

    const stop = new AbortController();
    const asked = request(target, 'GET', '/api/x', undefined, { signal: stop.signal }).catch(() => undefined);
    expect(outcomeOf(last())).toBe('waiting');
    stop.abort();
    await asked;
    expect([outcomeOf(last()), failed(last())]).toEqual(['cancelled', false]);
  });

  it('leaves no trace of a request that was refused before it was sent', async () => {
    const plain = { baseUrl: () => 'http://server.example/', token: () => 'tok' };
    await request(plain, 'GET', '/api/x').catch(() => undefined);
    expect(requestLog.entries()).toEqual([]);
  });
});
