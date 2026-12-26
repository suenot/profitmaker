/** Exchange accounts: who sees them, and what they hold. Reads only; every person has a paper account. */

import { beforeAll, describe, expect, it } from 'bun:test';
import {
  balancesSchema,
  exchangeAccountsSchema,
  ledgerSchema,
  leverageMarketsSchema,
  leveragesSchema,
  myTradesSchema,
  ordersSchema,
  positionsSchema,
  transferBalancesSchema,
  transferWalletsSchema,
} from '@profitmaker/types/contract';
import { expectError, get, refused, run, send } from '../src/client';

const NOWHERE = '00000000-0000-4000-8000-00000000dead';
let account = { account_id: '', exchange: '' };

beforeAll(async () => {
  const { accounts } = await run('alice', 'accounts.list', {});
  const paper = accounts.find((a) => a.exchange === 'binance')!;
  account = { account_id: paper.id, exchange: paper.exchange };
});

const ascending = (values: number[]) => values.every((v, i) => i === 0 || values[i - 1]! <= v);

describe('the list', () => {
  it('is the same over HTTP and as a command, and holds no key', async () => {
    const list = await get(exchangeAccountsSchema, '/api/v2/account/list', {}, 'alice');
    expect(list.accounts.map((a) => a.id)).toContain(account.account_id);
    expect((await run('alice', 'accounts.list', {})).accounts).toEqual(list.accounts);
    expect(JSON.stringify(list)).not.toMatch(/secret|api_?key|passphrase/i);
  });

  it('is empty for an access token: it has no exchange accounts', async () => {
    expect((await run('api', 'accounts.list', {})).accounts).toEqual([]);
    await refused('api', 'account.balances', account, 'UNAUTHORIZED');
  });
});

describe('what an account holds', () => {
  const instrument = () => ({ ...account, symbol: 'BTC/USDT' });

  it('balances: currencies in order, nothing empty', async () => {
    const { balances } = await get(balancesSchema, '/api/v2/account/balances', account, 'alice');
    expect(balances.length).toBeGreaterThan(0);
    const currencies = balances.map((b) => b.currency);
    expect(currencies).toEqual([...currencies].sort());
    expect(balances.every((b) => b.total !== 0)).toBe(true);
  });

  it('orders, own trades and the ledger: oldest first', async () => {
    for (const status of ['open', 'all']) {
      const { orders } = await get(ordersSchema, '/api/v2/account/orders', { ...instrument(), status }, 'alice');
      expect(ascending(orders.map((o) => o.ts_us))).toBe(true);
      if (status === 'open') expect(orders.every((o) => o.status === 'open')).toBe(true);
    }
    const { orders: byDefault } = await get(ordersSchema, '/api/v2/account/orders', instrument(), 'alice');
    expect(byDefault.every((o) => o.status === 'open')).toBe(true);
    const { trades } = await get(myTradesSchema, '/api/v2/account/my-trades', instrument(), 'alice');
    expect(ascending(trades.map((t) => t.ts_us))).toBe(true);
    const { entries } = await get(ledgerSchema, '/api/v2/account/ledger', account, 'alice');
    expect(ascending(entries.map((e) => e.ts_us))).toBe(true);
  });

  it('positions, leverage and wallets answer in their shape', async () => {
    await get(positionsSchema, '/api/v2/account/positions', account, 'alice');
    await get(leverageMarketsSchema, '/api/v2/account/leverage-markets', account, 'alice');
    const { leverages } = await get(leveragesSchema, '/api/v2/account/leverages', { ...account, symbols: 'BTC/USDT:USDT' }, 'alice');
    expect(leverages.map((l) => l.symbol)).toEqual(['BTC/USDT:USDT']);
    const { wallets } = await get(transferWalletsSchema, '/api/v2/account/transfer-wallets', account, 'alice');
    expect(wallets.length).toBeGreaterThan(1);
    await get(transferBalancesSchema, '/api/v2/account/transfer-balances', { ...account, wallet: 'spot' }, 'alice');
  });

  it('says which provider answered', async () => {
    const res = await send('alice', `/api/v2/account/balances?${new URLSearchParams(account)}`);
    expect(res.headers.get('x-profitmaker-provider')).toBeTruthy();
  });
});

describe('refusals', () => {
  const ask = async (path: string, query: Record<string, string>) => send('alice', `/api/v2/account/${path}?${new URLSearchParams(query)}`);

  it('an account that is not theirs is not found', async () => {
    await expectError(await ask('balances', { ...account, account_id: NOWHERE }), 'NOT_FOUND');
  });

  it('an account is for its own exchange only, and any id of that exchange is right', async () => {
    await expectError(await ask('balances', { ...account, exchange: 'bybit' }), 'BAD_REQUEST');
    expect((await ask('balances', { ...account, exchange: 'binanceusdm' })).status).toBe(200);
  });

  it('missing or bad parameters are bad requests', async () => {
    await expectError(await ask('balances', { exchange: 'binance' }), 'BAD_REQUEST');
    await expectError(await ask('orders', { ...account, symbol: 'BTC/USDT', status: 'closed' }), 'BAD_REQUEST');
    await expectError(await ask('transfer-balances', account), 'BAD_REQUEST');
    const symbols = Array.from({ length: 51 }, (_, i) => `C${i}/USDT:USDT`).join(',');
    await expectError(await ask('leverages', { ...account, symbols }), 'BAD_REQUEST');
  });
});
