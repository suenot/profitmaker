/** An exchange of a module in the Rust server: its provider runs in the process of the modules, which comes and goes. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exchangesSchema, tickerSchema } from '@profitmaker/types/contract';
import { get, run, send, sendRaw, StreamClient } from '../src/client';
import { prices, seedModules } from '../src/modules';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

const IDLE_SECONDS = 1;
const AT = { exchange: 'mockex', market: 'spot', symbol: 'BTC/MOCK' } as const;

describe.skipIf(!STARTS_SERVER || !Bun.env.CONTRACT_SERVER_CMD)('the process of an exchange that a module brings', () => {
  let on: Target;
  let root: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'pm-providers-host-'));
    const dir = join(root, 'modules');
    mkdirSync(dir);
    seedModules(dir, [prices('1.0.0', 100)]);
    on = await openTarget('selfhost', { env: { PROFITMAKER_DEMO: '0', MODULES_DIR: dir, PROFITMAKER_HOST_IDLE_SECONDS: String(IDLE_SECONDS) } });
  }, 60_000);
  afterAll(async () => {
    await on?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const last = async () => (await get(tickerSchema, '/api/v2/market/ticker', AT, 'api', on)).last;
  const listed = async () => {
    const { providers } = await run('alice', 'providers.list', {}, { on });
    const { exchanges } = await get(exchangesSchema, '/api/v2/market/exchanges', {}, 'api', on);
    return providers.some((provider) => provider.id === 'prices') && exchanges.includes('mockex');
  };
  const children = async () => (await new Response(Bun.spawn(['pgrep', '-P', String(on.pid)]).stdout).text()).split('\n').filter(Boolean);
  const stopped = async () => {
    const deadline = Date.now() + (IDLE_SECONDS + 5) * 1000;
    while ((await children()).length) {
      if (Date.now() > deadline) throw new Error('the process still runs');
      await Bun.sleep(50);
    }
  };

  it('is known from the first request on, and starts again only for its data', async () => {
    expect(await listed()).toBe(true);
    await stopped();
    expect(await listed()).toBe(true);
    expect(await children()).toEqual([]);
    expect(await last()).toBe(100);
    expect(await children()).toHaveLength(1);
  });

  it('runs for as long as somebody watches', async () => {
    const client = await StreamClient.signedIn('alice', on);
    client.send({ op: 'subscribe', id: 'live', channel: { type: 'ticker', ...AT } });
    await client.next('ticker');
    const [process] = await children();
    await Bun.sleep(IDLE_SECONDS * 3000);
    expect(await children()).toEqual([process!]);
    await client.next('ticker', undefined, { from: client.messages.length });
    await client.close();
    await stopped();
  }, 30_000);

  it('comes back after a crash', async () => {
    const client = await StreamClient.signedIn('alice', on);
    client.send({ op: 'subscribe', id: 'live', channel: { type: 'ticker', ...AT } });
    await client.next('ticker');
    await send('alice', '/api/modules/prices/exit', { on });
    expect(await listed()).toBe(true);
    expect(await last()).toBe(100);
    await client.next('ticker', undefined, { from: client.messages.length, timeoutMs: 20_000 });
    await client.close();
  }, 60_000);

  it('answers questions about its provider to the server only', async () => {
    const body = JSON.stringify({ provider: 'prices', exchange: 'mockex', market: 'spot' });
    const headers = [`authorization: Bearer ${on.admin}`, 'content-type: application/json', 'x-pm-host-operator: 1'];
    for (const path of ['/providers/symbols', '/api/modules/prices/../../../providers/symbols', '/api/modules/.%2E/.%2E/providers/symbols', '/api/modules/prices/.%2E/.%2E/.%2E/providers/symbols']) {
      const res = await sendRaw(on.url, 'POST', path, headers, body);
      expect(res, path).toMatch(/^HTTP\/1\.1 4\d\d /);
      expect(res, path).not.toContain('BTC/MOCK');
    }
  });
});
