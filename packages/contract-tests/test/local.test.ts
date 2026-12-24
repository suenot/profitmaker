/** The local install: one person on their own machine, the page's token in place of a sign-in. The suite starts it itself. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { runtimeInfoSchema } from '@profitmaker/types/contract';
import { get, send, sendCommand, StreamClient } from '../src/client';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

describe.skipIf(!STARTS_SERVER)('local install', () => {
  let on: Target;
  beforeAll(async () => {
    on = await openTarget('local');
  }, 60_000);
  afterAll(() => on?.stop());

  it('says it is local', async () => {
    const res = await send('nobody', '/api/runtime', { on });
    expect(runtimeInfoSchema.parse(await res.json()).mode).toBe('local');
    expect((await get(runtimeInfoSchema, '/api/runtime', {}, 'nobody')).mode).toBe('selfhost');
  });

  it('answers only by its own name', async () => {
    const res = await send('nobody', '/api/runtime', { on, headers: { host: 'rebound.example' } });
    expect(res.status).toBe(403);
  });

  it('lets the page read, write and trade with its token', async () => {
    const list = await sendCommand('alice', 'accounts.list', {}, { on });
    expect(list.status).toBe(200);
    expect((await sendCommand('alice', 'dashboards.create', { title: 'Here' }, { on })).status).toBe(200);
    expect((await sendCommand('nobody', 'dashboards.list', {}, { on })).status).toBe(401);
    // Accounts of a local install live in the OS keychain, which a test must not touch. So the page's order is
    // refused for its account; the token's order is refused for its access.
    const order = { account_id: 'none', exchange: 'binance', symbol: 'BTC/USDT', side: 'buy', type: 'market', amount: 0.001 };
    const reason = async (caller: 'alice' | 'api') => {
      const res = await sendCommand(caller, 'orders.place', order, { on });
      expect(res.ok).toBe(false);
      return ((await res.json()) as { error: { message: string } }).error.message;
    };
    expect(await reason('api')).toContain('needs trade access');
    expect(await reason('alice')).not.toContain('needs trade access');
  });

  it('signs the page in on the stream', async () => {
    const page = await StreamClient.signedIn('alice', on);
    expect(await page.command('dashboards.list')).toMatchObject({ ok: true });
    page.close();
  });
});
