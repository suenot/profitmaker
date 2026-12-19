import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTRACT_MAJOR } from '@profitmaker/types/contract/version';
import { runCommand } from './commands';
import { ApiError, CLIENT_ID, request } from './http';
import { loadRuntime, needsReload } from './runtime';

const target = { baseUrl: () => 'http://server.test/', token: () => 'tok' };

afterEach(() => vi.unstubAllGlobals());

function stubFetch(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer(url, init);
  });
  return calls;
}

describe('server requests', () => {
  it('sends the token and the page id, and runs commands by name', async () => {
    const calls = stubFetch(() => Response.json({ dashboards: [] }));
    const out = await runCommand(target, 'dashboards.list', {});
    expect(out).toEqual({ dashboards: [] });
    expect(calls[0]!.url).toBe('http://server.test/api/v2/commands/dashboards.list');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer tok', 'x-client-id': CLIENT_ID, 'content-type': 'application/json' });
    expect(calls[0]!.init.body).toBe('{}');
  });

  it('turns contract errors into codes', async () => {
    stubFetch(() => Response.json({ error: { code: 'NO_UI_CLIENT', message: 'No terminal page', retryable: true } }, { status: 503 }));
    await expect(runCommand(target, 'ui.getState', {})).rejects.toMatchObject({ code: 'NO_UI_CLIENT', status: 503, retryable: true });
    stubFetch(() => Response.json({ error: 'Authentication required' }, { status: 401 }));
    await expect(request(target, 'GET', '/api/x')).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'Authentication required' });
    stubFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    const err = await request(target, 'GET', '/api/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'NETWORK', status: 0, retryable: true });
  });

  it('reads the runtime and asks for a reload on another contract major', async () => {
    const info = {
      mode: 'cloud', version: '3.20.0', contract: { version: '1.2.0', major: CONTRACT_MAJOR }, demo: false,
      features: { agent_dock: false, local_files: false, keychain: false, sso: true, stream_v2: true },
    };
    const calls = stubFetch(() => Response.json(info));
    const got = await loadRuntime(target);
    expect(calls[0]!.url).toBe('http://server.test/api/runtime');
    expect(needsReload(got)).toBe(false);
    expect(needsReload({ contract: { version: '2.0.0', major: CONTRACT_MAJOR + 1 } })).toBe(true);
  });
});
