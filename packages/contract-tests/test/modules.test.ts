/** Modules: the installed list, the files of their widgets, their own routes, and who may install, switch and remove them. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InstalledModule } from '@profitmaker/module-sdk';
import { refused, run, send, sendCommand, sendRaw, type Caller, type RequestOptions } from '../src/client';
import { FUTURE, guest, linkOut, PROBE, QUIET, seedModules, startRegistry, type Registry } from '../src/modules';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

describe.skipIf(!STARTS_SERVER)('modules', () => {
  const operatorToken = crypto.randomUUID();
  const operator = { 'x-modules-admin-token': operatorToken };
  let on: Target;
  let registry: Registry;
  let root: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'pm-modules-'));
    const dir = join(root, 'modules');
    mkdirSync(dir);
    seedModules(dir, [PROBE, QUIET]);
    writeFileSync(join(root, 'outside.txt'), 'a file of the server');
    linkOut(dir, PROBE, 'outside.txt', join(root, 'outside.txt'));
    registry = await startRegistry([guest('1.0.0'), guest('1.1.0'), guest('1.0.0', 'helper'), FUTURE]);
    on = await openTarget('selfhost', {
      env: {
        MODULES_DIR: dir,
        MODULES_ADMIN_TOKEN: operatorToken,
        BUN_CONFIG_REGISTRY: registry.url,
        BUN_INSTALL_CACHE_DIR: join(root, 'cache'),
      },
    });
  }, 60_000);
  afterAll(async () => {
    await on?.stop();
    registry?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const ask = (caller: Caller, path: string, opts: RequestOptions = {}) => send(caller, path, { on, ...opts });
  const answer = async (res: Response | Promise<Response>, status = 200): Promise<any> => {
    const got = await res;
    const text = await got.text();
    expect(got.status, text).toBe(status);
    return JSON.parse(text);
  };
  const installed = async (): Promise<InstalledModule[]> => (await answer(ask('alice', '/api/modules/'))).modules;
  const find = async (id: string) => (await installed()).find((m) => m.id === id);
  const widgetTypes = async () => (await run('alice', 'widgets.listTypes', {}, { on })).modules;

  describe('the list', () => {
    it('shows what is installed', async () => {
      const list = await answer(ask('alice', '/api/modules/'));
      expect(list).toMatchObject({ apiVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/), viewer: { canManage: false } });
      const probe = list.modules.find((m: InstalledModule) => m.id === 'probe');
      expect(probe).toMatchObject({ npmName: 'module-probe', version: '1.0.0', enabled: true, manifest: { id: 'probe', frontend: { entry: 'web/index.js' } } });
      expect(probe.error).toBeUndefined();
      expect(JSON.stringify(list)).not.toContain(root);
    });

    it('answers at the address without the slash too', async () => {
      expect((await answer(ask('api', '/api/modules'))).modules.length).toBeGreaterThan(1);
    });

    it('tells an admin that they may manage it', async () => {
      expect((await answer(ask('admin', '/api/modules/'))).viewer).toEqual({ canManage: true });
      expect((await answer(ask('api', '/api/modules/'))).viewer).toEqual({ canManage: false });
    });

    it('needs a sign-in', async () => {
      for (const path of ['/api/modules/', '/api/modules/search?q=listing', '/api/modules/probe/echo']) {
        expect((await ask('nobody', path)).status, path).toBe(401);
      }
    });

    it('adds the widgets of modules to the widget types', async () => {
      expect(await widgetTypes()).toEqual(
        expect.arrayContaining([
          { type: 'probe.card', module_id: 'probe', title: 'Probe card' },
          { type: 'probe.list', module_id: 'probe', title: 'Probe list' },
        ]),
      );
    });
  });

  describe('files for the page', () => {
    const file = async (path: string) => {
      const res = await ask('nobody', path);
      return { status: res.status, type: res.headers.get('content-type')?.split(';')[0], cache: res.headers.get('cache-control'), text: await res.text() };
    };

    it('are public and never cached blindly', async () => {
      const cache = 'no-cache';
      expect(await file('/modules/probe/bundle.js')).toEqual({ status: 200, type: 'application/javascript', cache, text: 'export default "probe";' });
      expect(await file('/modules/probe/style.css')).toEqual({ status: 200, type: 'text/css', cache, text: '.probe { color: red }' });
      expect(await file('/modules/probe/assets/mark.svg')).toMatchObject({ status: 200, type: 'image/svg+xml', cache });
      expect(await file('/modules/probe/assets/deep/data.json')).toEqual({ status: 200, type: 'application/json', cache, text: '{"deep":true}' });
      expect(await file('/modules/probe/assets/raw.bin')).toMatchObject({ status: 200, type: 'application/octet-stream', text: 'raw' });
    });

    it('are not there for a module without a page part or without an install', async () => {
      for (const id of ['quiet', 'nope']) {
        expect(await file(`/modules/${id}/bundle.js`)).toMatchObject({ status: 404, text: 'module bundle not found' });
        expect(await file(`/modules/${id}/style.css`)).toMatchObject({ status: 404, text: 'module stylesheet not found' });
        expect(await file(`/modules/${id}/assets/mark.svg`)).toMatchObject({ status: 404, text: 'asset not found' });
      }
      expect((await file('/modules/probe/assets/nope.svg')).status).toBe(404);
    });

    it('never lead out of the folder of the page part', async () => {
      const ways = ['..%2f..%2fprivate.txt', '%2e%2e/%2e%2e/private.txt', '..%2f..%2f..%2f..%2f..%2foutside.txt', '%2fetc%2fhosts', 'outside.txt', '..%5c..%5cprivate.txt', 'mark.svg%00.txt', 'deep'];
      for (const way of ways) {
        const got = await file(`/modules/probe/assets/${way}`);
        expect({ way, status: got.status }).toEqual({ way, status: 404 });
        expect(got.text).not.toContain('not for the page');
        expect(got.text).not.toContain('a file of the server');
      }
    });
  });

  describe('routes of a module', () => {
    it('get the request as it was sent', async () => {
      const res = await ask('alice', '/api/modules/probe/echo?a=1&b=%2F%20x', { method: 'POST', body: { hello: 'мир' }, headers: { 'x-custom': 'kept' } });
      expect(res.headers.get('x-probe')).toBe('yes');
      const got = await answer(res, 201);
      expect(got).toMatchObject({ method: 'POST', path: '/echo', query: '?a=1&b=%2F%20x', body: '{"hello":"мир"}' });
      expect(got.headers).toMatchObject({ 'content-type': 'application/json', 'x-custom': 'kept' });
      for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
        expect(await answer(ask('alice', '/api/modules/probe/echo', { method }), 201)).toMatchObject({ method, body: '' });
      }
    });

    it('learn who asks from the server, never from the caller, and see no credential', async () => {
      const forged = { 'x-pm-user-id': 'someone', 'x-pm-user-auth-id': 'someone', 'x-pm-user-role': 'admin', cookie: 'session=1', 'proxy-authorization': 'Basic x', ...operator };
      const [alice, admin, api] = await Promise.all(
        (['alice', 'admin', 'api'] as const).map(async (who) => (await answer(ask(who, '/api/modules/probe/echo', { headers: forged }), 201)).headers as Record<string, string>),
      );
      for (const headers of [alice!, admin!, api!]) {
        for (const name of ['authorization', 'proxy-authorization', 'cookie', 'x-pm-user-role', 'x-modules-admin-token', 'x-pm-host-token']) expect(headers).not.toHaveProperty(name);
        expect(JSON.stringify(headers)).not.toContain('admin"');
      }
      expect(alice!['x-pm-user-id']).toEqual(expect.any(String));
      expect(alice!['x-pm-user-auth-id']).toMatch(/^00000000-0000-4000-8000-/);
      expect(admin!['x-pm-user-id']).not.toBe(alice!['x-pm-user-id']);
      expect(admin!['x-pm-user-auth-id']).not.toBe(alice!['x-pm-user-auth-id']);
      expect(api).not.toHaveProperty('x-pm-user-id');
      expect(api).not.toHaveProperty('x-pm-user-auth-id');
    });

    it('take a large body', async () => {
      const bytes = crypto.getRandomValues(new Uint8Array(60_000));
      const body = new Uint8Array(3_000_000).map((_, i) => bytes[i % bytes.length]!);
      const res = await fetch(`${on.url}/api/modules/probe/hash`, { method: 'POST', headers: { authorization: `Bearer ${on.alice}` }, body });
      expect(await res.text()).toBe(new Bun.CryptoHasher('sha256').update(body).digest('hex'));
    });

    it('can stream their answer, and learn that the reader is gone', async () => {
      const gone = new AbortController();
      const res = await fetch(`${on.url}/api/modules/probe/events`, { headers: { authorization: `Bearer ${on.alice}` }, signal: gone.signal });
      expect(res.headers.get('content-type')).toBe('text/event-stream');
      const reader = res.body!.getReader();
      const next = async () => new TextDecoder().decode((await reader.read()).value);
      expect(await next()).toBe('data: first\n\n');
      expect(await answer(ask('alice', '/api/modules/probe/next', { method: 'POST' }))).toEqual({ open: 1 });
      expect(await next()).toBe('data: second\n\n');
      gone.abort();
      await reader.read().catch(() => undefined);
      for (let i = 0; ; i++) {
        const { open } = await answer(ask('alice', '/api/modules/probe/next', { method: 'POST' }));
        if (open === 0) break;
        expect(i).toBeLessThan(50);
        await Bun.sleep(100);
      }
    });

    it('answer 500 without the reason when their code fails, and go on', async () => {
      expect(await answer(ask('alice', '/api/modules/probe/throw'), 500)).toEqual({ error: 'Internal server error' });
      expect(await answer(ask('alice', '/api/modules/probe/nope'), 404)).toEqual({ error: 'no such route of the probe' });
    });

    it('are not there for a module without routes or without an install', async () => {
      for (const id of ['quiet', 'nope']) {
        expect(await answer(ask('alice', `/api/modules/${id}/echo`), 404)).toEqual({ error: `module "${id}" not found or has no routes` });
      }
    });
  });

  describe('who may change the list', () => {
    const CHANGES: Array<[method: string, path: string, body?: unknown]> = [
      ['POST', '/api/modules/install', { name: 'module-guest' }],
      ['POST', '/api/modules/probe/enable'],
      ['POST', '/api/modules/probe/disable'],
      ['POST', '/api/modules/probe/upgrade'],
      ['DELETE', '/api/modules/probe'],
    ];

    it('is an admin or the holder of the operator token, nobody else', async () => {
      for (const [method, path, body] of CHANGES) {
        for (const token of ['', 'wrong']) {
          expect(await answer(ask('alice', path, { method, body, headers: { 'x-modules-admin-token': token } }), 403)).toMatchObject({ error: 'operator credential required' });
        }
        expect((await ask('nobody', path, { method, body, headers: operator })).status).toBe(401);
      }
      expect(await find('probe')).toMatchObject({ enabled: true });
      expect(await find('guest')).toBeUndefined();
    });

    // A module gets the paths below its own address, and the server that cleans one up may see another route in it.
    it('has no way around through the address of a module', async () => {
      const paths = [
        '/api/modules/probe/disable/',
        '/api/modules/probe/../quiet/disable',
        '/api/modules/probe/x/../disable',
        '/api/modules/probe/%2e%2e/quiet/disable',
        '/api/modules/probe/..%2fquiet%2fdisable',
        '/api/modules/probe/.%2E/.%2E/.%2E/host/state',
        '/api/modules//probe/disable',
      ];
      const headers = [`authorization: Bearer ${on.alice}`, 'x-pm-host-operator: 1', 'x-modules-admin-token: wrong'];
      for (const path of paths) {
        for (const method of ['GET', 'POST']) {
          const res = await sendRaw(on.url, method, path, headers);
          expect(res, path).toMatch(/^HTTP\/1\.1 \d{3} /);
          expect(res, path).not.toContain(root);
        }
      }
      expect(await find('probe')).toMatchObject({ enabled: true });
      expect(await find('quiet')).toMatchObject({ enabled: true });
    });

    it('is only an admin on a server without an operator token', async () => {
      for (const [method, path, body] of CHANGES) {
        const res = await send('alice', path, { method, body, headers: operator });
        expect(await answer(res, 503)).toMatchObject({ error: 'module management disabled' });
      }
      expect(await answer(send('admin', '/api/modules/nope/enable', { method: 'POST' }), 404)).toMatchObject({ error: 'enable failed' });
    });

    it('holds for commands too', async () => {
      await refused('alice', 'modules.disable', { id: 'probe' }, 'FORBIDDEN', { on });
      await refused('alice', 'modules.install', { name: 'module-guest' }, 'FORBIDDEN', { on, headers: { 'x-modules-admin-token': 'wrong' } });
      await refused('alice', 'modules.enable', { id: 'probe' }, 'UPSTREAM_UNAVAILABLE');
      await refused('admin', 'modules.enable', { id: 'nope' }, 'NOT_FOUND');
    });
  });

  describe('the life of a module', () => {
    it('stops and starts without an install', async () => {
      const post = (path: string) => ask('alice', path, { method: 'POST', headers: operator });
      expect((await answer(post('/api/modules/probe/disable'))).module).toMatchObject({ id: 'probe', enabled: false });
      expect((await find('probe'))!.enabled).toBe(false);
      expect((await ask('alice', '/api/modules/probe/echo')).status).toBe(404);
      expect((await answer(post('/api/modules/probe/enable'))).module).toMatchObject({ id: 'probe', enabled: true });
      expect((await ask('alice', '/api/modules/probe/echo')).status).toBe(201);
      expect(await answer(post('/api/modules/nope/enable'), 404)).toEqual({ error: 'enable failed', details: 'unknown module nope' });
      expect(await answer(post('/api/modules/nope/disable'), 404)).toMatchObject({ error: 'disable failed' });
    });

    it('comes from the registry, moves to a newer version and goes', async () => {
      const post = (path: string, body?: unknown) => ask('admin', path, { method: 'POST', body });
      const { module } = await answer(post('/api/modules/install', { name: 'module-guest', version: '1.0.0' }));
      expect(module).toMatchObject({ id: 'guest', npmName: 'module-guest', version: '1.0.0', enabled: true });
      expect(await answer(ask('alice', '/api/modules/guest/version'))).toEqual({ version: '1.0.0' });
      expect(await widgetTypes()).toContainEqual({ type: 'guest.card', module_id: 'guest', title: 'Card 1.0.0' });
      expect(await (await ask('nobody', '/modules/guest/bundle.js')).text()).toBe("export default '1.0.0';");

      const upgraded = (await answer(post('/api/modules/guest/upgrade'))).module as InstalledModule;
      expect(upgraded).toMatchObject({ id: 'guest', version: '1.1.0' });
      // A server that keeps running old code says so; else the new code answers.
      expect(await answer(ask('alice', '/api/modules/guest/version'))).toEqual({ version: upgraded.pendingRestart ? '1.0.0' : '1.1.0' });
      expect(await widgetTypes()).toContainEqual({ type: 'guest.card', module_id: 'guest', title: 'Card 1.1.0' });
      expect(await (await ask('nobody', '/modules/guest/bundle.js')).text()).toBe("export default '1.1.0';");

      expect(await answer(ask('admin', '/api/modules/guest', { method: 'DELETE' }))).toEqual({ id: 'guest', pendingRestart: expect.any(Boolean) });
      expect(await find('guest')).toBeUndefined();
      expect((await ask('alice', '/api/modules/guest/version')).status).toBe(404);
      expect((await ask('nobody', '/modules/guest/bundle.js')).status).toBe(404);
      expect(await answer(ask('admin', '/api/modules/guest', { method: 'DELETE' }), 404)).toEqual({ error: 'uninstall failed', details: 'unknown module guest' });
      expect((await ask('alice', '/api/modules/probe/echo')).status).toBe(201);
    }, 60_000);

    it('does not begin with a bad name, a missing package or a newer terminal', async () => {
      const install = (body: unknown) => answer(ask('admin', '/api/modules/install', { method: 'POST', body }), 400);
      expect(await install({ name: '--registry=http://127.0.0.1:9' })).toMatchObject({ error: 'install failed', details: expect.stringContaining('invalid') });
      expect(await install({})).toMatchObject({ error: 'install failed' });
      expect(await install({ name: 'module-nope' })).toMatchObject({ error: 'install failed' });
      expect(await install({ name: 'module-future' })).toMatchObject({ error: 'install failed', details: expect.stringContaining('99.0.0') });
      expect(await install({ url: 'http://127.0.0.1:9/a.tgz' })).toMatchObject({ error: 'install failed' });
      expect((await installed()).map((m) => m.id).sort()).toEqual(['probe', 'quiet']);
    }, 60_000);

    it('works through commands', async () => {
      const opts = { on, headers: operator };
      expect(await run('alice', 'modules.install', { name: 'module-helper' }, opts)).toMatchObject({ ok: true, result: { module: { id: 'helper', enabled: true } } });
      expect(await run('admin', 'modules.disable', { id: 'helper' }, { on })).toMatchObject({ ok: true, result: { module: { id: 'helper', enabled: false } } });
      expect(await run('alice', 'modules.enable', { id: 'helper' }, opts)).toMatchObject({ ok: true, result: { module: { id: 'helper', enabled: true } } });
      await refused('alice', 'modules.enable', { id: 'nope' }, 'NOT_FOUND', opts);
      await refused('alice', 'modules.install', { name: 'module-nope' }, 'BAD_REQUEST', opts);
      await refused('alice', 'modules.install', { name: 'module-guest', url: 'https://example.test/a.tgz' }, 'BAD_REQUEST', opts);
    }, 60_000);
  });

  describe('search', () => {
    it('finds the built-in list while the registry cannot be reached', async () => {
      const got = await answer(ask('alice', '/api/modules/search?q=listing'));
      expect(got).toMatchObject({ npmError: expect.stringContaining('npm registry') });
      expect(got.results).toContainEqual(expect.objectContaining({ name: 'profitmaker-module-listing', source: 'catalog' }));
      const { results } = await run('alice', 'modules.search', { query: 'listing' }, { on });
      expect(results).toContainEqual(expect.objectContaining({ name: 'profitmaker-module-listing', source: 'catalog' }));
    });

    it('says that the registry is missing when nothing else is found', async () => {
      expect(await answer(ask('alice', '/api/modules/search?q=no-such-module'), 502)).toMatchObject({ error: expect.stringContaining('npm registry') });
      expect((await sendCommand('alice', 'modules.search', { query: 'no-such-module' }, { on })).status).toBe(502);
    });
  });
});
