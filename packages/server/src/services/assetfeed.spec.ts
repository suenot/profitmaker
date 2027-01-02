import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS, assetFeedKeySchema, assetFeedMentionsSchema, type CommandArgs } from '@profitmaker/types/contract';

vi.mock('../db', () => ({ repos: {} }));

import { setKeychainStoreForTests } from '../keys/registry';
import { FRESH_MIN_MS, MENTIONS_CACHE_MS, PARTIAL_CACHE_MS, assetFeedKey, assetFeedMentions, clearMentionsCache, readSeries, removeAssetFeedKey, setAssetFeedKey } from './assetfeed';
import { clearKeptSecrets } from './userSecrets';

const KEY = 'af-user-key-1234';
const series = (...rows: Array<[string, unknown]>) => ({ success: true, data: { series: rows.map(([date, value]) => ({ date, value })), unit: 'posts', days: rows.length } });
const MENTIONS = series(['2026-12-20', 10], ['2026-12-21', 40]);
const INDEX = series(['2026-12-20', null], ['2026-12-21', 72]);
const answer = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const input = (i: Record<string, unknown> = {}): CommandArgs<'assetfeed.mentions'> => COMMANDS['assetfeed.mentions'].input.parse({ coin: 'BTC', ...i });
const keyInput = (api_key: string, if_none = false): CommandArgs<'assetfeed.setKey'> => COMMANDS['assetfeed.setKey'].input.parse({ api_key, if_none });

let reply: (kind: string, url: URL) => Response | Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;
let now = 0;

beforeEach(() => {
  clearMentionsCache();
  clearKeptSecrets();
  setKeychainStoreForTests(null);
  vi.stubEnv('USER_SECRETS_KEY', '');
  now = 1_000_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  reply = (kind) => answer(kind === 'mentions' ? MENTIONS : INDEX);
  fetchMock = vi.fn(async (url: string) => reply(new URL(url).searchParams.get('kind')!, new URL(url)));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setKeychainStoreForTests(undefined);
});

const code = async (ask: Promise<unknown>) => ask.then(() => 'answered', (e: { body?: { code: string } }) => e.body?.code ?? String(e));

describe('the AssetFeed key of a user', () => {
  it('is set, replaced and removed, and no answer carries it', async () => {
    const answers = [
      await assetFeedKey('u1'),
      await setAssetFeedKey('u1', keyInput(KEY)),
      await assetFeedKey('u1'),
      await assetFeedKey('u2'),
      await removeAssetFeedKey('u1'),
      await assetFeedKey('u1'),
    ];
    expect(answers.map((a) => a.is_set)).toEqual([false, true, true, false, false, false]);
    for (const a of answers) {
      expect(assetFeedKeySchema.parse(a)).toEqual(a);
      expect(JSON.stringify(a)).not.toContain(KEY);
    }
  });

  it('moved from a browser does not replace a key set later', async () => {
    await setAssetFeedKey('u1', keyInput('the-newer-key'));
    expect(await setAssetFeedKey('u1', keyInput('the-older-key', true))).toEqual({ is_set: true, kept_in: 'memory' });
    await assetFeedMentions('u1', input());
    expect((fetchMock.mock.calls[0]![1].headers as Record<string, string>).authorization).toBe('Bearer the-newer-key');
  });
});

describe('mentions of a coin', () => {
  it('need a key: nobody is asked without one', async () => {
    expect(await code(assetFeedMentions('u1', input()))).toBe('CONFLICT');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('are two requests with the key in the header, never in the address', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    const out = await assetFeedMentions('u1', input({ coin: 'btc', days: 7 }));
    expect(assetFeedMentionsSchema.parse(out)).toEqual(out);
    expect(out).toMatchObject({
      coin: 'BTC',
      days: 7,
      mentions: [{ date: '2026-12-20', value: 10 }, { date: '2026-12-21', value: 40 }],
      index: [{ date: '2026-12-20', value: null }, { date: '2026-12-21', value: 72 }],
    });
    expect(JSON.stringify(out)).not.toContain(KEY);
    const calls = fetchMock.mock.calls.map(([url, init]) => ({ url: new URL(url), init }));
    expect(calls.map((c) => c.url.searchParams.get('kind'))).toEqual(['mentions', 'index']);
    for (const { url, init } of calls) {
      expect(url.origin + url.pathname).toBe('https://api.assetfeed.com/api/v2/get_chart_data');
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ class: 'crypto', identifier: 'BTC', days: '7' });
      expect(url.href).not.toContain(KEY);
      expect(init).toMatchObject({ redirect: 'error', headers: { authorization: `Bearer ${KEY}` } });
    }
  });

  it('ask for 7 days unless told otherwise, the window every key covers', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    const week = series(...Array.from({ length: 7 }, (_, i): [string, unknown] => [`2026-12-${17 + i}`, 10 + i]));
    reply = (_, url) => (url.searchParams.get('days') === '7' ? answer(week) : answer({ success: false, error: { code: 'tier_restricted' } }, 403));
    const out = await assetFeedMentions('u1', input());
    expect(out.days).toBe(7);
    expect(out.mentions).toHaveLength(7);
  });

  it.each([
    [401, 'invalid_api_key', 7, 'FORBIDDEN', 'AssetFeed: the API key was not accepted. Check it, or get a new one at assetfeed.com.'],
    [403, 'tier_restricted', 30, 'FORBIDDEN', 'AssetFeed: this key does not include 30 days. Choose a shorter window.'],
    [403, 'tier_restricted', 7, 'FORBIDDEN', 'AssetFeed: this key does not include this data.'],
    [403, undefined, 7, 'FORBIDDEN', 'AssetFeed: this account cannot use the data right now. Check it at assetfeed.com.'],
    [429, 'credits_exhausted', 7, 'RATE_LIMITED', 'AssetFeed: this key has no requests left for now. Try again after 2026-12-20.'],
    [429, 'member_limit_reached', 7, 'RATE_LIMITED', 'AssetFeed: this key has no requests left for now. Try again after 2026-12-20.'],
    [402, 'insufficient_credits', 7, 'RATE_LIMITED', 'AssetFeed: this key has no requests left for now. Try again after 2026-12-20.'],
    [429, 'rate_limited', 7, 'RATE_LIMITED', 'AssetFeed: too many requests in a short time. Try again later.'],
  ] as const)('say what happened and what to do: %s %s, %s days', async (status, error, days, expected, message) => {
    await setAssetFeedKey('u1', keyInput(KEY));
    reply = () => answer({ success: false, error: { code: error, message: `SERVER ${KEY}`, resets_at: '2026-12-20T00:00:00Z' } }, status);
    const failure = await assetFeedMentions('u1', input({ days })).then(() => null, (e: unknown) => e as { body: { code: string; message: string } });
    expect(failure!.body).toMatchObject({ code: expected, message });
  });

  it('say why the sentiment is missing when only that was refused', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    reply = (kind) => (kind === 'mentions' ? answer(MENTIONS) : answer({ success: false, error: { code: 'credits_exhausted' } }, 429));
    const out = await assetFeedMentions('u1', input());
    expect(out.index).toBeNull();
    expect(out.index_problem).toBe('AssetFeed: this key has no requests left for now. Try again later.');
    expect(assetFeedMentionsSchema.parse(out)).toEqual(out);
  });

  it('can be asked for up to a year, the longest window AssetFeed has', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    for (const days of [14, 30, 90]) expect((await assetFeedMentions('u1', input({ days }))).days).toBe(days);
  });

  it('are kept for hours, since a day of data changes once', async () => {
    expect(MENTIONS_CACHE_MS).toBeGreaterThanOrEqual(6 * 60 * 60_000);
    expect(PARTIAL_CACHE_MS).toBeGreaterThanOrEqual(60 * 60_000);
  });

  it('are kept for the user who asked, and shared by requests at the same time', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    await setAssetFeedKey('u2', keyInput('another-key'));
    const [a, b] = await Promise.all([assetFeedMentions('u1', input()), assetFeedMentions('u1', input())]);
    expect(b).toBe(a);
    now += MENTIONS_CACHE_MS - 1;
    expect(await assetFeedMentions('u1', input())).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await assetFeedMentions('u1', input({ days: 90 }));
    await assetFeedMentions('u2', input());
    expect(fetchMock).toHaveBeenCalledTimes(6);
    now += 1;
    await assetFeedMentions('u1', input());
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it('asked for afresh, are read again unless the kept answer is younger than a minute', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    await assetFeedMentions('u1', input());
    now += FRESH_MIN_MS - 1;
    await assetFeedMentions('u1', input({ fresh: true }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    now += 1;
    await assetFeedMentions('u1', input({ fresh: true }));
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('are not kept over a change of the key', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    await assetFeedMentions('u1', input());
    await setAssetFeedKey('u1', keyInput('a-second-key'));
    await assetFeedMentions('u1', input());
    expect((fetchMock.mock.calls.at(-1)![1].headers as Record<string, string>).authorization).toBe('Bearer a-second-key');
    await removeAssetFeedKey('u1');
    expect(await code(assetFeedMentions('u1', input()))).toBe('CONFLICT');
  });

  it('come without the sentiment when only that failed, and are asked for again sooner', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    reply = (kind) => (kind === 'mentions' ? answer(MENTIONS) : answer('oops', 500));
    expect((await assetFeedMentions('u1', input())).index).toBeNull();
    now += PARTIAL_CACHE_MS;
    reply = (kind) => (kind === 'mentions' ? answer(MENTIONS) : answer({ success: false }, 404));
    expect((await assetFeedMentions('u1', input())).index).toEqual([]);
    now += PARTIAL_CACHE_MS;
    await assetFeedMentions('u1', input());
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('refusals say what to do, name no key, and are not kept', async () => {
    await setAssetFeedKey('u1', keyInput(KEY));
    const cases: Array<[Response | Error, string]> = [
      [answer({ success: false, error: { message: `bad key ${KEY}` } }, 401), 'FORBIDDEN'],
      [answer({ success: false }, 403), 'FORBIDDEN'],
      [answer({}, 402), 'RATE_LIMITED'],
      [answer({}, 429), 'RATE_LIMITED'],
      [answer({}, 404), 'NOT_FOUND'],
      [answer({}, 422), 'NOT_FOUND'],
      [answer({}, 500), 'UPSTREAM_UNAVAILABLE'],
      [answer({ success: false }), 'UPSTREAM_UNAVAILABLE'],
      [answer('<html>'), 'UPSTREAM_UNAVAILABLE'],
      [new TypeError(`fetch failed ${KEY}`), 'UPSTREAM_UNAVAILABLE'],
      [new DOMException('late', 'TimeoutError'), 'TIMEOUT'],
    ];
    for (const [given, expected] of cases) {
      reply = (kind) => {
        if (kind === 'index') return answer(INDEX);
        if (given instanceof Error) throw given;
        return given;
      };
      const failure = await assetFeedMentions('u1', input()).then(() => null, (e: unknown) => e as { body: { code: string; message: string } });
      expect(failure!.body.code).toBe(expected);
      expect(failure!.body.message).not.toContain(KEY);
    }
    expect(fetchMock).toHaveBeenCalledTimes(cases.length * 2);
  });

  it('are invented in demo mode: a key is still asked for, nobody is called', async () => {
    const env = { PROFITMAKER_DEMO: '1', PROFITMAKER_DEMO_NOW: '2026-12-01T12:00:00Z' };
    expect(await code(assetFeedMentions('u1', input(), env))).toBe('CONFLICT');
    await setAssetFeedKey('u1', keyInput('any-demo-key'));
    const out = await assetFeedMentions('u1', input({ days: 7 }), env);
    expect(assetFeedMentionsSchema.parse(out)).toEqual(out);
    expect(out.mentions).toHaveLength(7);
    expect(out.mentions.at(-1)!.date).toBe('2026-12-01');
    expect(await assetFeedMentions('u1', input({ days: 7 }), env)).toEqual(out);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('an answer of AssetFeed', () => {
  it('keeps a day without a value as null, never as zero, and skips rows without a day', () => {
    expect(readSeries(series(['2026-12-19', '12'], ['2026-12-20T00:00:00Z', 5], ['not a day', 7], ['2026-12-21', null]))).toEqual([
      { date: '2026-12-19', value: null },
      { date: '2026-12-20', value: 5 },
      { date: '2026-12-21', value: null },
    ]);
    expect(readSeries({ success: true, data: { series: [null, 3, { value: 1 }] } })).toEqual([]);
    expect(readSeries({ success: true, data: {} })).toEqual([]);
  });

  it('is refused when it is something else', () => {
    for (const bad of [null, 'text', [], { success: false, data: { series: [] } }, { success: true }, { data: [] }]) expect(readSeries(bad)).toBeNull();
  });
});
