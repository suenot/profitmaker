/** The Rust server reaches ccxt through a Bun process of its own: when it runs and when it does not. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { exchangesSchema, tickerSchema } from '@profitmaker/types/contract';
import { get, run, send, StreamClient } from '../src/client';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

const IDLE_SECONDS = 1;
const AT = { exchange: 'binanceus', market: 'spot', symbol: 'BTC/USDT' } as const;

describe.skipIf(!STARTS_SERVER || !Bun.env.CONTRACT_SERVER_CMD)('the process of ccxt', () => {
  let on: Target;
  beforeAll(async () => {
    on = await openTarget('selfhost', { fakeExchange: true, env: { PROFITMAKER_HOST_IDLE_SECONDS: String(IDLE_SECONDS), KEYS_MASTER_KEY: 'ab'.repeat(32) } });
  }, 60_000);
  afterAll(() => on?.stop());

  const children = async () => (await new Response(Bun.spawn(['pgrep', '-P', String(on.pid)]).stdout).text()).split('\n').filter(Boolean);
  const stopped = async () => {
    const deadline = Date.now() + (IDLE_SECONDS + 5) * 1000;
    while ((await children()).length) {
      if (Date.now() > deadline) throw new Error('the process still runs');
      await Bun.sleep(50);
    }
  };
  const ticker = () => get(tickerSchema, '/api/v2/market/ticker', AT, 'api', on);

  it('does not run for the list of exchanges', async () => {
    const { exchanges } = await get(exchangesSchema, '/api/v2/market/exchanges', {}, 'api', on);
    expect(exchanges).toContain('binanceus');
    expect(await children()).toEqual([]);
  });

  it('does not run for an exchange with a typed connector, except for the account data that has none', async () => {
    // The network is closed here, so there is no price, but somebody was asked for it.
    const price = await send('api', `/api/v2/market/ticker?${new URLSearchParams({ ...AT, exchange: 'binance' })}`, { on });
    expect(price.ok).toBe(false);
    const add = async (exchange: string) =>
      ({ exchange, account_id: (await run('alice', 'accounts.create', { source: 'db', exchange, label: exchange, api_key: 'contract-key', secret: 'contract-secret' }, { on })).id });
    // ccxt knows no wallets of Kraken.
    expect((await run('alice', 'account.transferWallets', await add('kraken'), { on })).supported).toBe(false);
    expect(await children()).toEqual([]);

    expect((await run('alice', 'account.ledger', await add('binance'), { on })).entries).toHaveLength(1);
    expect(await children()).toHaveLength(1);
    await stopped();
  }, 30_000);

  it('starts once for requests that come together, and stops when nobody asks', async () => {
    await Promise.all(Array.from({ length: 8 }, ticker));
    expect(await children()).toHaveLength(1);
    await stopped();
    expect((await ticker()).last).toBeGreaterThan(0);
    await stopped();
  }, 30_000);

  it('stays while somebody follows a stream', async () => {
    const client = await StreamClient.signedIn('alice', on);
    client.send({ op: 'subscribe', id: 'trades', channel: { type: 'trades', ...AT } });
    await client.next('trades');
    const running = await children();
    expect(running).toHaveLength(1);
    await Bun.sleep((IDLE_SECONDS + 1) * 1000);
    expect(await children()).toEqual(running);
    client.close();
    await stopped();
  }, 30_000);
});
