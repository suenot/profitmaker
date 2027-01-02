/** A module that brings an exchange: orders on it work, turning it off ends its live topics, turning it on serves them again. */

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
const orders = new Map();
const signed = (config) => {
  if (config.apiKey !== 'module-key' || config.secret !== 'module-secret') throw Object.assign(new Error('unknown key'), { name: 'AuthenticationError' });
};
const ticker = (symbol) => ({ symbol, timestamp: Date.now(), bid: 100, ask: 101, last: 100.5 });
const factory = {
  id: 'mock',
  displayName: 'Mock Provider',
  supportedExchanges: ['mockex'],
  priority: 150,
  capabilities: { markets: ['spot'], trading: true },
  create: (config) => ({
    fetchTicker: async (symbol) => ticker(symbol),
    fetchOrderBook: async (symbol) => ({ symbol, timestamp: Date.now(), bids: [[100, 1]], asks: [[101, 1]] }),
    fetchTrades: async () => [],
    fetchOHLCV: async () => [],
    fetchBalance: async () => (signed(config), { free: { MOCK: 9 }, used: { MOCK: 1 }, total: { MOCK: 10 } }),
    getCapabilities: async () => ({ has: {}, symbols: ['MOCK/USDT'], markets: ['MOCK/USDT'], timeframes: ['1m'] }),
    getMarket: async (symbol) => ({ symbol, active: true, type: 'spot', precision: { amount: 1e-5, price: 1e-2 }, limits: {} }),
    supportsWatch: (dataType) => dataType === 'ticker',
    watch: async (dataType, symbol) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return ticker(symbol);
    },
    trading: {
      createOrder: async (symbol, type, side, amount, price, params) => {
        signed(config);
        const order = { id: String(orders.size + 1), clientOrderId: params?.clientOrderId, timestamp: Date.now(), symbol, type, side, amount, price, filled: 0, remaining: amount, status: 'open' };
        orders.set(order.id, order);
        return order;
      },
      cancelOrder: async (id) => {
        signed(config);
        const order = orders.get(id);
        order.status = 'canceled';
        return order;
      },
      fetchMyTrades: async () => [],
      fetchOrders: async () => [...orders.values()],
      fetchOpenOrders: async () => [...orders.values()].filter((order) => order.status === 'open'),
      fetchPositions: async () => [],
      fetchLedger: async () => [],
      leverageMarkets: async () => ({ markets: {} }),
      fetchLeverages: async () => ({}),
      setLeverage: async () => ({}),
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

  it('places, lists and cancels an order with the keys of the account (#452)', async () => {
    const input = { source: 'db', exchange: 'mockex', label: 'Module', api_key: 'module-key', secret: 'module-secret' } as const;
    const account = { account_id: (await run('alice', 'accounts.create', input, { on })).id, exchange: 'mockex' };
    const at = { ...account, market: 'spot', symbol: 'MOCK/USDT' } as const;
    expect((await run('alice', 'account.balances', { ...account, wallet: 'spot' }, { on })).balances).toMatchObject([{ currency: 'MOCK', free: 9, used: 1, total: 10 }]);

    const placed = await run('alice', 'orders.place', { ...at, side: 'buy', type: 'limit', amount: 0.5, price: 90 }, { on });
    expect(placed).toMatchObject({ symbol: 'MOCK/USDT', side: 'buy', status: 'open', amount: 0.5, price: 90 });
    const open = async () => (await run('alice', 'account.orders', { ...at, status: 'open' }, { on })).orders.map((order) => order.id);
    expect(await open()).toEqual([placed.id]);
    await run('alice', 'orders.cancel', { ...at, order_id: placed.id }, { on });
    expect(await open()).toEqual([]);
  });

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
