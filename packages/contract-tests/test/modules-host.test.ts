/** The Rust server runs modules in a Bun process of their own: when it runs, what it knows, and how it comes back. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, send, type Caller, type RequestOptions } from '../src/client';
import { guest, PROBE, QUIET, seedModules, startRegistry, type Registry } from '../src/modules';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

const IDLE_SECONDS = 1;
/** What the server got from the suite and keeps to itself. */
const OWN_SECRETS = ['API_TOKEN', 'AUTH_INTERNAL_SECRET', 'EXCHANGE_KEYS_SECRET', 'DATABASE_URL', 'MODULES_ADMIN_TOKEN'];

describe.skipIf(!STARTS_SERVER || !Bun.env.CONTRACT_SERVER_CMD)('the process of the modules', () => {
  let on: Target;
  let registry: Registry;
  let root: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'pm-modules-host-'));
    const dir = join(root, 'modules');
    mkdirSync(dir);
    seedModules(dir, [PROBE, QUIET]);
    registry = await startRegistry([guest('1.0.0'), guest('1.1.0')]);
    on = await openTarget('selfhost', {
      env: {
        MODULES_DIR: dir,
        MODULES_ADMIN_TOKEN: crypto.randomUUID(),
        PROFITMAKER_HOST_IDLE_SECONDS: String(IDLE_SECONDS),
        PROFITMAKER_MODULES_ENV: 'PROBE_SETTING',
        PROBE_SETTING: 'for the module',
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
  const text = async (path: string) => {
    const res = await ask('alice', path);
    expect(res.status, path).toBe(200);
    return res.text();
  };
  const children = async () => (await new Response(Bun.spawn(['pgrep', '-P', String(on.pid)]).stdout).text()).split('\n').filter(Boolean);
  const stopped = async () => {
    const deadline = Date.now() + (IDLE_SECONDS + 5) * 1000;
    while ((await children()).length) {
      if (Date.now() > deadline) throw new Error('the process still runs');
      await Bun.sleep(50);
    }
  };

  it('does not run for a page load', async () => {
    await stopped();
    expect(JSON.parse(await text('/api/modules/')).modules).toHaveLength(2);
    expect(await text('/modules/probe/bundle.js')).toContain('probe');
    await text('/modules/probe/style.css');
    await text('/modules/probe/assets/mark.svg');
    expect((await run('alice', 'widgets.listTypes', {}, { on })).modules).toHaveLength(2);
    expect((await ask('alice', '/api/modules/nobody/echo')).status).toBe(404);
    expect(await children()).toEqual([]);
  });

  it('starts once for requests that come together, and stops when nobody asks', async () => {
    await stopped();
    await Promise.all(Array.from({ length: 8 }, () => text('/api/modules/probe/env')));
    expect(await children()).toHaveLength(1);
    await stopped();
  });

  it('runs while an answer is open', async () => {
    const gone = new AbortController();
    const res = await fetch(`${on.url}/api/modules/probe/events`, { headers: { authorization: `Bearer ${on.alice}` }, signal: gone.signal });
    const reader = res.body!.getReader();
    await reader.read();
    const [process] = await children();
    await Bun.sleep((IDLE_SECONDS + 1) * 1000);
    expect(await children()).toEqual([process!]);
    gone.abort();
    await stopped();
  });

  it('does not know the secrets of the server', async () => {
    const names: string[] = JSON.parse(await text('/api/modules/probe/env'));
    expect(names).toContain('PATH');
    expect(names).toContain('PROBE_SETTING');
    expect(names.filter((name) => OWN_SECRETS.includes(name))).toEqual([]);
  });

  it('comes back after a crash', async () => {
    expect((await ask('alice', '/api/modules/probe/exit')).status).toBe(502);
    await text('/api/modules/probe/env');
  });

  it('runs the new code after an upgrade, with no restart of the server', async () => {
    const change = async (path: string, body?: object) => {
      const res = await ask('admin', `/api/modules/${path}`, { method: 'POST', body });
      expect(res.status, await res.text()).toBe(200);
    };
    await change('install', { name: 'module-guest', version: '1.0.0' });
    expect(JSON.parse(await text('/api/modules/guest/version'))).toEqual({ version: '1.0.0' });
    await change('guest/upgrade');
    expect(JSON.parse(await text('/api/modules/guest/version'))).toEqual({ version: '1.1.0' });
    const { modules } = JSON.parse(await text('/api/modules/'));
    const upgraded = modules.find((module: { id: string }) => module.id === 'guest');
    expect(upgraded.version).toBe('1.1.0');
    expect(upgraded.pendingRestart).toBeFalsy();
  });
});
