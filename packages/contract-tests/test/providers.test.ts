/** An exchange that a module brings: it is used like any other, for as long as its module runs. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candlesSchema, exchangesSchema, marketInfoSchema, orderBookSchema, symbolsSchema, tickerSchema, tradesSchema } from '@profitmaker/types/contract';
import { expectError, get, refused, run, send, StreamClient } from '../src/client';
import { packageName, prices, seedModules, startRegistry, TAKEOVER, type Registry } from '../src/modules';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

const AT = { exchange: 'mockex', market: 'spot', symbol: 'BTC/MOCK' } as const;

describe.skipIf(!STARTS_SERVER)('an exchange of a module', () => {
  let on: Target;
  let registry: Registry;
  let root: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'pm-providers-'));
    const dir = join(root, 'modules');
    mkdirSync(dir);
    seedModules(dir, [TAKEOVER]);
    registry = await startRegistry([prices('1.0.0', 100), prices('1.1.0', 200)]);
    on = await openTarget('selfhost', {
      env: {
        // Paper accounts have no keys to trade with. The internet stays blocked.
        PROFITMAKER_DEMO: '0',
        MODULES_DIR: dir,
        MODULES_ADMIN_TOKEN: crypto.randomUUID(),
        KEYS_MASTER_KEY: 'ab'.repeat(32),
        BUN_CONFIG_REGISTRY: registry.url,
        BUN_INSTALL_CACHE_DIR: join(root, 'cache'),
      },
    });
    await run('admin', 'modules.install', { name: packageName('prices'), version: '1.0.0' }, { on });
  }, 60_000);
  afterAll(async () => {
    await on?.stop();
    registry?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const read = <T>(schema: { parse(value: unknown): T }, path: string, query: Record<string, string> = {}) => get(schema, `/api/v2/market/${path}`, query, 'api', on);
  const ticker = (symbol: string = AT.symbol) => send('api', `/api/v2/market/ticker?${new URLSearchParams({ ...AT, symbol })}`, { on });
  const providers = async () => (await run('alice', 'providers.list', {}, { on })).providers;
  const watch = async () => {
    const client = await StreamClient.signedIn('alice', on);
    client.send({ op: 'subscribe', id: 'live', channel: { type: 'ticker', ...AT } });
    expect((await client.next('ticker')).data).toMatchObject(AT);
    return client;
  };

  it('is listed with the module that brings it', async () => {
    expect((await read(exchangesSchema, 'exchanges')).exchanges).toEqual(expect.arrayContaining(['mockex', 'binance']));
    expect((await providers()).find((provider) => provider.id === 'prices')).toMatchObject({
      display_name: 'Prices',
      kind: 'module',
      module_id: 'prices',
      priority: 150,
      capabilities: { exchanges: ['mockex'], markets: ['spot'], trading: true },
    });
  });

  it('answers in the shapes of the contract', async () => {
    expect((await read(symbolsSchema, 'symbols', { exchange: 'mockex', market: 'spot' })).symbols).toEqual(['BTC/MOCK']);
    expect(await read(marketInfoSchema, 'info', AT)).toMatchObject({ ...AT, base: 'BTC', quote: 'MOCK', contract: false });
    expect(await read(tickerSchema, 'ticker', AT)).toMatchObject({ ...AT, last: 100, bid: 99, ask: 101 });
    expect((await read(orderBookSchema, 'orderbook', AT)).asks).toEqual([[101, 2]]);
    expect((await read(tradesSchema, 'trades', AT)).trades.map((trade) => trade.id)).toEqual(['1']);
    expect((await read(candlesSchema, 'candles', { ...AT, timeframe: '1h' })).candles).toMatchObject([{ close: 100, volume: 3 }]);
    await expectError(await ticker('NOPE/MOCK'), 'BAD_SYMBOL');
  });

  it('cannot take the place of a provider of the server', async () => {
    const listed = (await providers()).filter((provider) => provider.id === 'ccxt');
    expect(listed).toMatchObject([{ kind: 'builtin' }]);
  });

  it('trades with the keys of the account', async () => {
    const add = async (api_key: string) => {
      const input = { source: 'db', exchange: 'mockex', label: api_key, api_key, secret: 'module-secret' } as const;
      return { account_id: (await run('alice', 'accounts.create', input, { on })).id, exchange: 'mockex' };
    };
    const account = await add('module-key');
    expect((await run('alice', 'account.balances', { ...account, wallet: 'spot' }, { on })).balances).toMatchObject([{ currency: 'MOCK', free: 9, used: 1, total: 10 }]);

    const order = { ...account, market: 'spot', symbol: 'BTC/MOCK', side: 'buy', type: 'limit', amount: 0.5, price: 90 } as const;
    const placed = await run('alice', 'orders.place', order, { on });
    expect(placed).toMatchObject({ symbol: 'BTC/MOCK', side: 'buy', status: 'open', amount: 0.5, price: 90 });
    const open = async () => (await run('alice', 'account.orders', { ...account, market: 'spot', symbol: 'BTC/MOCK', status: 'open' }, { on })).orders;
    expect((await open()).map((o) => o.id)).toEqual([placed.id]);
    await run('alice', 'orders.cancel', { ...account, market: 'spot', symbol: 'BTC/MOCK', order_id: placed.id }, { on });
    expect(await open()).toEqual([]);

    const denied = await refused('alice', 'account.balances', { ...(await add('other-key')), wallet: 'spot' }, 'EXCHANGE_ACCESS_DENIED', { on });
    expect(JSON.stringify(denied)).not.toContain('module-secret');
  });

  it('goes with its module and comes back with it', async () => {
    const client = await watch();
    const from = client.messages.length;
    await run('admin', 'modules.disable', { id: 'prices' }, { on });
    expect(await client.next('error', (message) => message.fatal, { from, timeoutMs: 15_000 })).toMatchObject({ fatal: true, error: { code: 'NO_PROVIDER' } });
    await client.close();

    expect((await providers()).map((provider) => provider.id)).not.toContain('prices');
    expect((await read(exchangesSchema, 'exchanges')).exchanges).not.toContain('mockex');
    await expectError(await ticker(), 'NO_PROVIDER');

    await run('admin', 'modules.enable', { id: 'prices' }, { on });
    expect((await ticker()).status).toBe(200);
    await (await watch()).close();
  }, 60_000);

  it('answers from the new version after an upgrade', async () => {
    const client = await watch();
    const answer = await send('admin', '/api/modules/prices/upgrade', { on, method: 'POST' });
    expect(answer.status).toBe(200);
    const { module } = (await answer.json()) as { module: { version: string; pendingRestart?: boolean } };
    expect(module.version).toBe('1.1.0');
    const last = module.pendingRestart ? 100 : 200;
    expect(await read(tickerSchema, 'ticker', AT)).toMatchObject({ last });
    const from = client.messages.length;
    expect(await client.next('ticker', (message) => message.data.last === last, { from, timeoutMs: 20_000 })).toMatchObject({ data: AT });
    await client.close();
  }, 60_000);
});
