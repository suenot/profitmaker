import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiToken, localPageToken, setApiToken, setLocalPageToken } from './credentials';
import { adoptLocalConfig } from './localConfig';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const at = (hostname: string, hash = '') => ({ hostname, hash, pathname: '/', search: '' });

afterEach(() => {
  setApiToken(null);
  setLocalPageToken(null);
});

describe('adoptLocalConfig', () => {
  it('takes the API token from the local server on a loopback origin', async () => {
    const f = vi.fn(async () => json({ token: 'local-1' }));
    expect(await adoptLocalConfig(at('127.0.0.1'), f as never, () => undefined)).toBe(true);
    expect(f).toHaveBeenCalledWith('/local-config', { credentials: 'same-origin', cache: 'no-store' });
    expect(apiToken()).toBe('local-1');
    expect(localPageToken()).toBeUndefined();
  });

  it('keeps the page token of the owner\'s link and takes it off the address bar', async () => {
    const page = 'a'.repeat(64);
    const clear = vi.fn();
    const f = vi.fn(async (url: string) => (url === '/local-config' ? json({ token: 'api-1' }) : json({ sources: [] })));
    await adoptLocalConfig(at('localhost', `#page_token=${page}`), f as never, clear);
    expect(localPageToken()).toBe(page);
    expect(clear).toHaveBeenCalledWith('/');
    expect(f).toHaveBeenCalledWith('/api/v2/commands/accounts.sources', expect.objectContaining({ headers: expect.objectContaining({ authorization: `Bearer ${page}` }) }));
  });

  it('drops a saved page token the server no longer knows', async () => {
    setLocalPageToken('b'.repeat(64));
    const f = vi.fn(async (url: string) => (url === '/local-config' ? json({ token: 'api-1' }) : json({ error: 'Invalid token' }, 403)));
    await adoptLocalConfig(at('localhost'), f as never, () => undefined);
    expect(localPageToken()).toBeUndefined();
  });

  it('drops a saved page token even when /local-config is gone, keeps it when the server is unreachable', async () => {
    setLocalPageToken('d'.repeat(64));
    const html = vi.fn(async (url: string) => (url === '/local-config' ? new Response('<html>', { headers: { 'content-type': 'text/html' } }) : json({ error: 'Invalid token' }, 403)));
    await adoptLocalConfig(at('localhost'), html as never, () => undefined);
    expect(localPageToken()).toBeUndefined();
    setLocalPageToken('e'.repeat(64));
    await adoptLocalConfig(at('localhost'), (async () => {
      throw new TypeError('offline');
    }) as never, () => undefined);
    expect(localPageToken()).toBe('e'.repeat(64));
  });

  it('does nothing on a public origin, a 404 or a page that is not JSON', async () => {
    const f = vi.fn(async () => json({ token: 'x' }));
    expect(await adoptLocalConfig(at('terminal.marketmaker.cc', `#page_token=${'c'.repeat(64)}`), f as never)).toBe(false);
    expect(f).not.toHaveBeenCalled();
    expect(localPageToken()).toBeUndefined();
    expect(await adoptLocalConfig(at('localhost'), (async () => new Response('not found', { status: 404 })) as never)).toBe(false);
    expect(await adoptLocalConfig(at('localhost'), (async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })) as never)).toBe(false);
    expect(apiToken()).toBeUndefined();
  });
});
