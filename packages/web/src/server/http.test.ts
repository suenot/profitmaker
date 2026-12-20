import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTRACT_MAJOR } from '@profitmaker/types/contract/version';
import { runCommand } from './commands';
import { ApiError, CLIENT_ID, request, requestAny } from './http';
import { loadRuntime, needsReload } from './runtime';

const target = { baseUrl: () => 'https://server.test/', token: () => 'tok' };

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
    expect(calls[0]!.url).toBe('https://server.test/api/v2/commands/dashboards.list');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer tok', 'x-client-id': CLIENT_ID, 'content-type': 'application/json' });
    expect(calls[0]!.init.body).toBe('{}');
  });

  it('reads any status for the proxy, and still throws when nothing answers', async () => {
    const calls = stubFetch(() => Response.json({ success: false, status: 401, data: { error: 'bad key' } }, { status: 401 }));
    await expect(requestAny(target, 'POST', '/api/proxy/request', { url: 'https://api.example/x' })).resolves.toEqual({ status: 401, body: { success: false, status: 401, data: { error: 'bad key' } } });
    expect(calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer tok' });
    stubFetch(() => new Response('<html>', { status: 502 }));
    await expect(requestAny(target, 'POST', '/api/proxy/request', {})).resolves.toEqual({ status: 502, body: null });
    stubFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(requestAny(target, 'POST', '/api/proxy/request', {})).rejects.toMatchObject({ code: 'NETWORK' });
    // A body that breaks while being read is a failure, not an empty answer.
    stubFetch(() => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('connection reset')) }), { status: 200 }));
    await expect(requestAny(target, 'POST', '/api/proxy/request', {})).rejects.toMatchObject({ code: 'NETWORK' });
    // An outside key never goes to a plain-HTTP server, with or without a terminal token.
    const plain = { baseUrl: () => 'http://server.example/', token: () => undefined };
    const sent = stubFetch(() => Response.json({}));
    await expect(requestAny(plain, 'POST', '/api/proxy/request', {}, { carriesSecret: true })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(sent).toHaveLength(0);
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

  it('sends the token only over https, to loopback or to the page origin', async () => {
    const { canSendToken } = await import('./http');
    expect(canSendToken('https://api.example.com/x', 'http://localhost:5173')).toBe(true);
    expect(canSendToken('http://127.0.0.1:3001/x', 'http://localhost:5173')).toBe(true);
    expect(canSendToken('http://10.0.0.5:3001/x', 'http://10.0.0.5:3001')).toBe(true);
    expect(canSendToken('http://10.0.0.5:3001/x', 'https://terminal.example.com')).toBe(false);
    const calls = stubFetch(() => Response.json({}));
    await expect(request({ baseUrl: () => 'http://10.0.0.5:3001', token: () => 'tok' }, 'GET', '/api/x')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(calls).toHaveLength(0);
    await request({ baseUrl: () => 'http://10.0.0.5:3001', token: () => undefined }, 'GET', '/api/x');
    expect(calls[0]!.init.headers).not.toHaveProperty('authorization');
  });

  it('times out a body that stalls after the headers', async () => {
    stubFetch((_url, init) => {
      const stream = new ReadableStream({
        start(controller) {
          init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    });
    await expect(request(target, 'GET', '/api/x', undefined, { timeoutMs: 30 })).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('reads the runtime and asks for a reload on another contract major', async () => {
    const info = {
      mode: 'cloud', version: '3.20.0', contract: { version: '1.2.0', major: CONTRACT_MAJOR }, demo: false,
      features: { agent_dock: false, local_files: false, keychain: false, sso: true, stream_v2: true },
    };
    const calls = stubFetch(() => Response.json(info));
    const got = await loadRuntime(target);
    expect(calls[0]!.url).toBe('https://server.test/api/runtime');
    expect(needsReload(got)).toBe(false);
    expect(needsReload({ contract: { version: '2.0.0', major: CONTRACT_MAJOR + 1 } })).toBe(true);
  });
});
