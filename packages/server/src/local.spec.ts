import { describe, expect, it } from 'vitest';
import { hasPageToken, hostAllowed, initPageToken, isPageToken, localConfigResponse, loopbackListenHost } from './local';

const req = (headers: Record<string, string>) => new Request('http://127.0.0.1:8770/local-config', { headers });

describe('local mode guards', () => {
  it('accepts only its own loopback Host (DNS rebinding)', () => {
    expect(hostAllowed(req({ host: '127.0.0.1:8770' }), 8770)).toBe(true);
    expect(hostAllowed(req({ host: 'localhost:8770' }), 8770)).toBe(true);
    expect(hostAllowed(req({ host: 'evil.example:8770' }), 8770)).toBe(false);
    expect(hostAllowed(req({ host: '127.0.0.1:9999' }), 8770)).toBe(false);
    expect(hostAllowed(req({}), 8770)).toBe(false);
  });

  it('listens on loopback only', () => {
    expect(loopbackListenHost(undefined)).toBe('127.0.0.1');
    expect(loopbackListenHost('localhost')).toBe('localhost');
    expect(() => loopbackListenHost('0.0.0.0')).toThrow('loopback only');
  });

  it('hands the token only to a same-origin page of this server', async () => {
    const ok = localConfigResponse(req({ host: '127.0.0.1:8770', 'sec-fetch-site': 'same-origin' }), { port: 8770, token: 't0k' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ token: 't0k' });
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('access-control-allow-origin')).toBeNull();
    // curl or a same-origin GET without Sec-Fetch-Site
    expect(localConfigResponse(req({ host: '127.0.0.1:8770' }), { port: 8770, token: 't0k' }).status).toBe(200);
    for (const h of <Record<string, string>[]>[
      { host: 'evil.example:8770', 'sec-fetch-site': 'same-origin' },
      { host: '127.0.0.1:8770', 'sec-fetch-site': 'cross-site' },
      { host: '127.0.0.1:8770', 'sec-fetch-site': 'same-site' },
      { host: '127.0.0.1:8770', origin: 'http://localhost:5173' },
      { host: '127.0.0.1:8770', origin: 'null' },
    ]) {
      expect(localConfigResponse(req(h), { port: 8770, token: 't0k' }).status).toBe(404);
    }
    expect(localConfigResponse(req({ host: '127.0.0.1:8770' }), { port: 8770, token: null }).status).toBe(404);
  });

  it('keeps the page token off /local-config: only the owner\'s link carries it', async () => {
    const page = initPageToken({ PROFITMAKER_PAGE_TOKEN: 'p'.repeat(64) }, true);
    expect(page).toBe('p'.repeat(64));
    expect(hasPageToken()).toBe(true);
    const res = localConfigResponse(new Request('http://127.0.0.1:8771/local-config', { headers: { host: '127.0.0.1:8771' } }), { port: 8771, token: 't'.repeat(40) });
    expect(await res.json()).toEqual({ token: 't'.repeat(40) });
    expect(isPageToken('p'.repeat(64))).toBe(true);
    expect(isPageToken('t'.repeat(40))).toBe(false);
    expect(isPageToken('p'.repeat(63))).toBe(false);
    // Without a configured token of 32 characters at least, nothing trades locally.
    expect(initPageToken({ PROFITMAKER_PAGE_TOKEN: 'short' }, true)).toBeNull();
    expect(hasPageToken()).toBe(false);
    expect(initPageToken({ PROFITMAKER_PAGE_TOKEN: 'p'.repeat(64) }, false)).toBeNull();
    expect(isPageToken('p'.repeat(64))).toBe(false);
  });
});
