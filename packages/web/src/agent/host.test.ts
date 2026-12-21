import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentHost, HostError } from './host';

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown }
let calls: Call[];
let answers: ((c: Call) => Response | Promise<Response>)[];
let docks: number;
let dockTtlMs: number;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  answers = [];
  docks = 0;
  dockTtlMs = 900_000;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const c: Call = { url, method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers)), body: init.body ? JSON.parse(String(init.body)) : undefined };
    if (url.endsWith('/api/v2/agent/dock')) return json(200, { url: 'http://127.0.0.1:8772', token: `t${++docks}`, expires_ts_us: (Date.now() + dockTtlMs) * 1000 });
    calls.push(c);
    return answers.shift()!(c);
  });
});
afterEach(() => vi.unstubAllGlobals());

const make = () => createAgentHost({ baseUrl: () => 'http://127.0.0.1:8770', token: () => 'page' });

describe('agent host client', () => {
  it('asks the server for a dock token once and sends only the two headers the host allows', async () => {
    const host = make();
    answers = [() => json(200, { sessions: [] }), () => json(201, { session: { id: 's' }, created: true })];
    await host.status();
    await host.ensure('claude');
    expect(docks).toBe(1);
    expect(calls.map((c) => [c.method, c.url])).toEqual([['GET', 'http://127.0.0.1:8772/api/v1/status'], ['POST', 'http://127.0.0.1:8772/api/v1/sessions/ensure']]);
    expect(calls[0]!.headers).toEqual({ authorization: 'Bearer t1' });
    expect(calls[1]!.headers).toEqual({ authorization: 'Bearer t1', 'content-type': 'application/json' });
    expect(calls[1]!.body).toEqual({ preset: 'claude' });
    expect(await host.terminalUrl()).toBe('ws://127.0.0.1:8772/api/v1/terminal');
  });

  it('renews a token near its end, and one the host refused, once', async () => {
    const host = make();
    dockTtlMs = 10_000;
    answers = [() => json(200, {}), () => json(200, {})];
    await host.status();
    await host.status();
    expect(docks).toBe(2);
    dockTtlMs = 900_000;
    answers = [() => json(401, {}), () => json(200, { version: '1' }), () => json(401, { error: { code: 'UNAUTHORIZED', message: 'no' } }), () => json(401, { error: { code: 'UNAUTHORIZED', message: 'no' } })];
    expect(await host.status()).toEqual({ version: '1' });
    expect(calls.at(-1)!.headers.authorization).toBe('Bearer t4');
    await expect(host.status()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('says OFFLINE when the host is not there and passes its own errors on', async () => {
    const host = make();
    answers = [() => Promise.reject(new TypeError('refused')), () => json(409, { error: { code: 'PRESET_UNAVAILABLE', message: 'Claude Code is not installed' } })];
    await expect(host.status()).rejects.toMatchObject({ code: 'OFFLINE' });
    await expect(host.ensure('claude')).rejects.toEqual(new HostError('PRESET_UNAVAILABLE', 'Claude Code is not installed'));
    // After a refused connection the address is asked anew.
    expect(docks).toBe(2);
    vi.stubGlobal('fetch', async () => json(404, { error: { code: 'NOT_FOUND', message: 'no agent host', retryable: false } }));
    await expect(make().status()).rejects.toMatchObject({ code: 'OFFLINE' });
  });
});
