import { afterEach, describe, expect, it } from 'bun:test';
import { ApiClient, ApiError, MODULES_ADMIN_HEADER } from './client';
import { moduleCommands } from './commands/modules';

type Seen = { url: string; headers: Record<string, string> };
const realFetch = globalThis.fetch;

function stubFetch(status: number, body: unknown): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string> });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return seen;
}

const cmd = (name: string) => moduleCommands.find((c) => c.name === name)!;

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('module lifecycle commands (#100)', () => {
  it('send X-Modules-Admin-Token only on the lifecycle calls', async () => {
    const seen = stubFetch(200, { module: { id: 'm' } });
    const api = new ApiClient({ baseUrl: 'http://x', token: 'bearer', modulesAdminToken: 'op-secret' });
    await cmd('modules_install').run({ api }, { name: 'profitmaker-module-x' });
    await cmd('modules_enable').run({ api }, { id: 'm' });
    await cmd('modules_disable').run({ api }, { id: 'm' });
    await api.get('/api/dashboards');
    expect(seen.slice(0, 3).map((s) => s.headers[MODULES_ADMIN_HEADER])).toEqual(['op-secret', 'op-secret', 'op-secret']);
    expect(seen[3].headers[MODULES_ADMIN_HEADER]).toBeUndefined();
    expect(seen.every((s) => s.headers.Authorization === 'Bearer bearer')).toBe(true);
  });

  it('say which credential is missing on 503/403', async () => {
    stubFetch(503, { error: 'module management disabled' });
    const api = new ApiClient({ baseUrl: 'http://x', token: 'bearer', modulesAdminToken: '' });
    const err = await cmd('modules_enable').run({ api }, { id: 'm' }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(503);
    expect(err.message).toContain('PROFITMAKER_MODULES_ADMIN_TOKEN');
  });
});

describe('modules_search (#119)', () => {
  it('returns the results list the server sends', async () => {
    const results = [{ name: 'profitmaker-module-x', version: '1.0.0', description: '', keywords: ['profitmaker-module'] }];
    const seen = stubFetch(200, { results });
    const api = new ApiClient({ baseUrl: 'http://x', token: 'bearer' });
    expect(await cmd('modules_search').run({ api }, { query: 'x y' })).toEqual(results);
    expect(seen[0].url).toBe('http://x/api/modules/search?q=x%20y');
  });
});
