/** What the server says about itself, who gets in, and the shape of every refusal. */

import { describe, expect, it } from 'bun:test';
import { CONTRACT_VERSION, describeCommands, providersSchema, runtimeInfoSchema } from '@profitmaker/types/contract';
import { expectError, get, refused, run, send } from '../src/client';

describe('runtime', () => {
  it('says it is healthy and which release it is, without a token', async () => {
    const res = await send('nobody', '/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', version: expect.any(String), db: true, demo: true });
  });

  it('gives its mode, contract and features without a token', async () => {
    const info = await get(runtimeInfoSchema, '/api/runtime', {}, 'nobody');
    expect(info.contract.version).toBe(CONTRACT_VERSION);
    expect(info.contract.major).toBe(Number(CONTRACT_VERSION.split('.')[0]));
    expect(info.demo).toBe(true);
    expect(info.features.stream_v2).toBe(true);
    expect(await run('api', 'runtime.info', {})).toEqual(info);
  });

  it('publishes the whole command catalog', async () => {
    const res = await send('api', '/api/v2/commands');
    expect(res.status).toBe(200);
    const catalog = (await res.json()) as { contract_version: string; commands: Array<{ name: string }> };
    expect(catalog.contract_version).toBe(CONTRACT_VERSION);
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    expect(catalog.commands.sort(byName)).toEqual(JSON.parse(JSON.stringify(describeCommands().sort(byName))));
  });

  it('lists its market data providers', async () => {
    const { providers } = await get(providersSchema, '/api/v2/providers');
    expect(providers.length).toBeGreaterThan(0);
    expect((await run('api', 'providers.list', {})).providers.map((p) => p.id).sort()).toEqual(providers.map((p) => p.id).sort());
  });
});

describe('access', () => {
  const PATHS = ['/api/v2/providers', '/api/v2/market/exchanges', '/api/v2/account/list', '/api/v2/commands'];

  it('answers nothing without a token', async () => {
    for (const path of PATHS) await expectError(await send('nobody', path), 'UNAUTHORIZED');
    await refused('nobody', 'dashboards.list', {}, 'UNAUTHORIZED');
    await refused('nobody', 'orders.place', {}, 'UNAUTHORIZED');
  });

  it('answers nothing with a token it does not know', async () => {
    for (const path of PATHS) await expectError(await send('nobody', path, { headers: { authorization: 'Bearer not-a-token' } }), 'FORBIDDEN');
  });

  it('knows no other path', async () => {
    expect((await send('api', '/api/nope')).status).toBe(404);
    await expectError(await send('api', '/api/v2/nope'), 'NOT_FOUND');
  });
});

describe('commands', () => {
  it('refuses an unknown name', async () => {
    await refused('api', 'nope.nope', {}, 'NOT_FOUND');
  });

  it('refuses input outside the catalog and names the field', async () => {
    expect((await refused('api', 'dashboards.create', {}, 'BAD_REQUEST')).message).toContain('title');
    expect((await refused('api', 'market.ticker', { exchange: 'binance', symbol: 'BTC/USDT', market: 'moon' }, 'BAD_REQUEST')).message).toContain('market');
  });

  it('refuses a body that is not JSON', async () => {
    await refused('api', 'dashboards.create', '{"title":', 'BAD_REQUEST');
  });

  it('refuses a command for the page while no page is open', async () => {
    await refused('bob', 'ui.getState', {}, 'NO_UI_CLIENT');
  });
});
