/** A module that brings a provider: turning it off ends its live topics, turning it on serves them again. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectError, run, send, StreamClient } from '../src/client';
import { seedModules, type ModuleSource } from '../src/modules';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

const ID = 'mock-provider';
const MOCKEX = { exchange: 'mockex', market: 'spot', symbol: 'MOCK/USDT' } as const;

const MODULE: ModuleSource = {
  id: ID,
  version: '1.0.0',
  manifest: { permissions: ['provider', 'market-data'] },
  files: {
    'backend.js': `
const ticker = (symbol) => ({ symbol, timestamp: Date.now(), bid: 100, ask: 101, last: 100.5 });
const factory = {
  id: 'mock',
  displayName: 'Mock Provider',
  supportedExchanges: ['mockex'],
  priority: 150,
  create: () => ({
    fetchTicker: async (symbol) => ticker(symbol),
    fetchOrderBook: async (symbol) => ({ symbol, timestamp: Date.now(), bids: [[100, 1]], asks: [[101, 1]] }),
    fetchTrades: async () => [],
    fetchOHLCV: async () => [],
    fetchBalance: async () => ({}),
    getCapabilities: async () => ({ has: {}, symbols: ['MOCK/USDT'], markets: ['MOCK/USDT'], timeframes: ['1m'] }),
    getMarket: async (symbol) => ({ symbol, active: true, type: 'spot', precision: { amount: 1e-5, price: 1e-2 }, limits: {} }),
    supportsWatch: (dataType) => dataType === 'ticker',
    watch: async (dataType, symbol) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return ticker(symbol);
    },
  }),
};
export default { start: (ctx) => { ctx.providers.register(factory); } };
`,
  },
};

// Provider modules run on the Bun server; the Rust server lists them as not supported yet (server-rs/README.md).
describe.skipIf(!STARTS_SERVER || !!Bun.env.CONTRACT_SERVER_CMD)('a module provider', () => {
  let on: Target;
  let root: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'pm-provider-module-'));
    const dir = join(root, 'modules');
    mkdirSync(dir);
    seedModules(dir, [MODULE]);
    on = await openTarget('selfhost', {
      fakeExchange: true,
      env: { MODULES_DIR: dir, KEYS_MASTER_KEY: 'ab'.repeat(32) },
    });
  }, 60_000);
  afterAll(async () => {
    await on?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const httpTicker = () => send('api', `/api/v2/market/ticker?${new URLSearchParams(MOCKEX)}`, { on });

  it('ends an open subscription with NO_PROVIDER when disabled, and serves a new one after enabled', async () => {
    expect((await httpTicker()).status).toBe(200);
    const client = await StreamClient.signedIn('alice', on);
    client.send({ op: 'subscribe', id: 'live', channel: { type: 'ticker', ...MOCKEX } });
    const live = await client.next('subscribed', (message) => message.id === 'live');
    expect(live.provider).toBe('mock');
    expect((await client.next('ticker', (message) => message.topic === live.topic)).data).toMatchObject(MOCKEX);

    await run('admin', 'modules.disable', { id: ID }, { on });
    const ended = await client.next('error', (message) => message.topic === live.topic && message.fatal);
    expect(ended.error.code).toBe('NO_PROVIDER');
    await expectError(await httpTicker(), 'NO_PROVIDER');

    client.send({ op: 'subscribe', id: 'while-off', channel: { type: 'ticker', ...MOCKEX } });
    const refused = await client.next('error', (message) => message.id === 'while-off');
    expect(refused).toMatchObject({ fatal: true, error: { code: 'NO_PROVIDER' } });

    await run('admin', 'modules.enable', { id: ID }, { on });
    client.send({ op: 'subscribe', id: 'again', channel: { type: 'ticker', ...MOCKEX } });
    const again = await client.next('subscribed', (message) => message.id === 'again');
    expect(again.provider).toBe('mock');
    expect((await client.next('ticker', (message) => message.topic === again.topic)).data).toMatchObject(MOCKEX);
    expect((await httpTicker()).status).toBe(200);
    await client.close();
  });
});
