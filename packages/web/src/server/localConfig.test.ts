import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiToken, setApiToken } from './credentials';
import { adoptLocalConfig } from './localConfig';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => setApiToken(null));

describe('adoptLocalConfig', () => {
  it('takes the token from the local server on a loopback origin', async () => {
    const f = vi.fn(async () => json({ token: 'local-1' }));
    expect(await adoptLocalConfig({ hostname: '127.0.0.1' }, f as never)).toBe(true);
    expect(f).toHaveBeenCalledWith('/local-config', { credentials: 'same-origin', cache: 'no-store' });
    expect(apiToken()).toBe('local-1');
  });

  it('prefers the page token, which alone trades', async () => {
    const f = vi.fn(async () => json({ token: 'api-1', page_token: 'page-1' }));
    expect(await adoptLocalConfig({ hostname: 'localhost' }, f as never)).toBe(true);
    expect(apiToken()).toBe('page-1');
  });

  it('does nothing on a public origin, a 404 or a page that is not JSON', async () => {
    const f = vi.fn(async () => json({ token: 'x' }));
    expect(await adoptLocalConfig({ hostname: 'terminal.marketmaker.cc' }, f as never)).toBe(false);
    expect(f).not.toHaveBeenCalled();
    expect(await adoptLocalConfig({ hostname: 'localhost' }, (async () => new Response('not found', { status: 404 })) as never)).toBe(false);
    expect(await adoptLocalConfig({ hostname: 'localhost' }, (async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })) as never)).toBe(false);
    expect(apiToken()).toBeUndefined();
  });
});
