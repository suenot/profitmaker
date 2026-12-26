/** An exchange that is reached through ccxt, in live mode: the whole way from the contract to ccxt and back, with a made-up exchange at its end. */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { apiErrorSchema, candlesSchema, exchangesSchema, marketInfoSchema, orderBookSchema, symbolsSchema, tickerSchema, tradesSchema } from '@profitmaker/types/contract';
import { expectError, get, refused, run, send, sendCommand, StreamClient } from '../src/client';
import { openTarget, STARTS_SERVER, type Target } from '../src/server';

const AT = { exchange: 'binanceus', market: 'spot', symbol: 'BTC/USDT' } as const;
const PRICE = 50_000;

describe.skipIf(!STARTS_SERVER)('an exchange through ccxt', () => {
  let on: Target;
  beforeAll(async () => {
    on = await openTarget('selfhost', { fakeExchange: true, env: { KEYS_MASTER_KEY: 'ab'.repeat(32) } });
  }, 60_000);
  afterAll(() => on?.stop());

  const read = <T>(schema: { parse(value: unknown): T }, path: string, query: Record<string, string> = {}) => get(schema, `/api/v2/market/${path}`, query, 'api', on);
  const ticker = (symbol: string) => send('api', `/api/v2/market/ticker?${new URLSearchParams({ ...AT, symbol })}`, { on });

  describe('its market data', () => {
    it('is listed next to the other exchanges', async () => {
      const { exchanges } = await read(exchangesSchema, 'exchanges');
      expect(exchanges).toEqual(expect.arrayContaining(['binanceus', 'binance', 'bybit']));
      expect(new Set(exchanges).size).toBe(exchanges.length);
    });

    it('answers in the shapes of the contract', async () => {
      const { symbols } = await read(symbolsSchema, 'symbols', { exchange: 'binanceus', market: 'spot' });
      expect(symbols).toEqual(expect.arrayContaining(['BTC/USDT']));
      expect(await read(marketInfoSchema, 'info', AT)).toMatchObject({ ...AT, base: 'BTC', quote: 'USDT', contract: false, min_amount: 0.001 });
      expect(await read(tickerSchema, 'ticker', AT)).toMatchObject({ ...AT, last: PRICE, bid: PRICE - 1, ask: PRICE + 1 });
      expect((await read(orderBookSchema, 'orderbook', { ...AT, limit: '1' })).bids[0]).toEqual([PRICE - 1, 1]);
      expect((await read(tradesSchema, 'trades', AT)).trades.map((trade) => trade.id)).toEqual(['1', '2']);
      expect((await read(candlesSchema, 'candles', { ...AT, timeframe: '1h' })).candles).toMatchObject([{ open: PRICE, volume: 3 }]);
    });

    it('fails with the reason in the code', async () => {
      await expectError(await ticker('NOPE/USDT'), 'BAD_SYMBOL');
      await expectError(await ticker('DOWN/USDT'), 'UPSTREAM_UNAVAILABLE');
      await expectError(await ticker('BUSY/USDT'), 'RATE_LIMITED');
    });

    it('streams what the exchange pushes and polls the rest', async () => {
      const client = await StreamClient.signedIn('alice', on);
      for (const type of ['trades', 'orderbook', 'ticker'] as const) client.send({ op: 'subscribe', id: type, channel: { type, ...AT } });
      const pushed = await client.next('trades', (message) => message.data.trades.some((trade) => Number(trade.id) > 11));
      expect(pushed.data).toMatchObject(AT);
      const book = await client.next('book_snapshot', undefined, { from: 0 });
      expect(book.data.bids).toEqual([[PRICE - 1, 1]]);
      const ticker = await client.next('ticker', undefined, { from: 0 });
      expect(ticker.data).toMatchObject({ ...AT, last: PRICE });
      await client.close();
    });

    it('refuses the live data of an exchange nobody knows, and goes on', async () => {
      const client = await StreamClient.signedIn('alice', on);
      for (const type of ['trades', 'ticker'] as const) {
        client.send({ op: 'subscribe', id: type, channel: { type, ...AT, exchange: 'nosuch' } });
        const { error } = await client.next('error', undefined, { from: 0 });
        expect(error.code).toBe('NO_PROVIDER');
      }
      await expectError(await send('api', `/api/v2/market/ticker?${new URLSearchParams({ ...AT, exchange: 'nosuch' })}`, { on }), 'NO_PROVIDER');
      expect((await ticker('BTC/USDT')).status).toBe(200);
      await client.close();
    });

    it('polls an exchange without live streams in ccxt', async () => {
      const client = await StreamClient.signedIn('alice', on);
      client.send({ op: 'subscribe', id: 'trades', channel: { type: 'trades', ...AT, exchange: 'bitbank' } });
      const polled = await client.next('trades');
      expect(polled.data).toMatchObject({ ...AT, exchange: 'bitbank' });
      expect(polled.data.trades.map((trade) => trade.id)).toEqual(['1', '2']);
      await client.close();
    });
  });

  describe('an account there', () => {
    let account = { account_id: '', exchange: 'binanceus' };
    const add = async (api_key: string) =>
      (await run('alice', 'accounts.create', { source: 'db', exchange: 'binanceus', label: api_key, api_key, secret: 'contract-secret' }, { on })).id;
    const order = (amount: number, extra: object = {}) => ({ ...account, market: 'spot' as const, symbol: 'BTC/USDT', side: 'buy' as const, type: 'limit' as const, amount, price: 40_000, ...extra });
    const open = async () => (await run('alice', 'account.orders', { ...account, market: 'spot', symbol: 'BTC/USDT', status: 'open' }, { on })).orders;

    beforeAll(async () => {
      account = { ...account, account_id: await add('contract-key') };
    });

    it('shows its balances', async () => {
      const { balances } = await run('alice', 'account.balances', { ...account, wallet: 'spot' }, { on });
      expect(balances).toEqual(expect.arrayContaining([expect.objectContaining({ currency: 'USDT', free: 900, used: 100, total: 1000 })]));
    });

    it('takes an order and gives it back', async () => {
      const placed = await run('alice', 'orders.place', order(0.5), { on });
      expect(placed).toMatchObject({ symbol: 'BTC/USDT', side: 'buy', type: 'limit', status: 'open', amount: 0.5, price: 40_000 });
      expect((await open()).map((o) => o.id)).toEqual([placed.id]);
      await run('alice', 'orders.cancel', { ...account, market: 'spot', symbol: 'BTC/USDT', order_id: placed.id }, { on });
      expect(await open()).toEqual([]);
      await refused('alice', 'orders.cancel', { ...account, market: 'spot', symbol: 'BTC/USDT', order_id: placed.id }, 'NOT_FOUND', { on });
    });

    it('refuses with the reason in the code', async () => {
      const error = await refused('alice', 'orders.place', order(1000), 'INSUFFICIENT_FUNDS', { on });
      expect(error.outcome).toBeUndefined();
      const stranger = { ...account, account_id: await add('refused') };
      const denied = await refused('alice', 'account.balances', { ...stranger, wallet: 'spot' }, 'EXCHANGE_ACCESS_DENIED', { on });
      expect(JSON.stringify(denied)).not.toContain('contract-secret');
    });

    it('finds an order whose answer was lost, and says so when it cannot', async () => {
      const found = await run('alice', 'orders.place', order(2), { on });
      expect((await open()).map((o) => o.id)).toEqual([found.id]);
      const { error } = apiErrorSchema.parse(await (await sendCommand('alice', 'orders.place', order(3), { on })).json());
      expect(error).toMatchObject({ outcome: 'unknown', retryable: false });
      expect(await open()).toHaveLength(1);
    }, 60_000);
  });

  // The Rust server reads this exchange with its own library, which has none of the data below.
  describe('the account data of an exchange with a typed connector', () => {
    let account = { account_id: '', exchange: 'binance' };
    const free = async (wallet: string) =>
      (await run('alice', 'account.transferBalances', { ...account, wallet }, { on })).balances.find((balance) => balance.currency === 'USDT')?.free ?? 0;

    beforeAll(async () => {
      const added = await run('alice', 'accounts.create', { source: 'db', exchange: 'binance', label: 'Typed', api_key: 'contract-key', secret: 'contract-secret' }, { on });
      account = { ...account, account_id: added.id };
    });

    it('has a ledger', async () => {
      const ledger = await run('alice', 'account.ledger', { ...account, wallet: 'spot' }, { on });
      expect(ledger).toMatchObject({ exchange: 'binance', entries: [{ id: '7', currency: 'USDT', amount: 1.5 }] });
    });

    it('knows the leverage of a contract without a position', async () => {
      const { leverages } = await run('alice', 'account.leverages', { ...account, symbols: ['BTC/USDT:USDT'] }, { on });
      expect(leverages).toMatchObject([{ symbol: 'BTC/USDT:USDT', leverage: 20 }]);
    });

    it('moves funds between its wallets, once', async () => {
      const { supported, wallets } = await run('alice', 'account.transferWallets', account, { on });
      expect(supported).toBe(true);
      expect(wallets.map((wallet) => wallet.id)).toEqual(expect.arrayContaining(['spot', 'funding']));
      expect([await free('spot'), await free('funding')]).toEqual([1000, 0]);

      const between = { ...account, currency: 'USDT', from: 'spot', to: 'funding' };
      const { transfer } = await run('alice', 'account.transfer', { ...between, amount: 10 }, { on });
      expect(transfer).toMatchObject({ currency: 'USDT', amount: 10, from: 'spot', to: 'funding' });
      expect([await free('spot'), await free('funding')]).toEqual([990, 10]);

      // Taken, but the answer was lost.
      const { error } = apiErrorSchema.parse(await (await sendCommand('alice', 'account.transfer', { ...between, amount: 2 }, { on })).json());
      expect(error).toMatchObject({ outcome: 'unknown', retryable: false });
      expect([await free('spot'), await free('funding')]).toEqual([988, 12]);
    });
  });
});
