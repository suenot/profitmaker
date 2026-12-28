import ccxt from 'ccxt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDbSource } from '../keys/dbSource';
import { masterKeys } from '../keys/masterKeys';
import { setKeySourcesForTests } from '../keys/registry';
import { memoryCredentials, uuids } from '../keys/testing';
import { sentOnceError } from '../market/errors';
import { accountRequestForOwner } from '../market/queries';
import { getCCXTInstance, type CCXTInstanceConfig } from '../services/ccxtCache';
import { ccxtProviderFactory } from './ccxtProvider';

/**
 * Orders and transfers on CEX.IO as the exchange receives them (#454). The real
 * ccxt class runs through ccxtCache and ccxtProvider; only market loading and
 * HTTP transport are replaced so nothing leaves the machine.
 */

const MARKET = {
  id: 'BTC-USDT',
  symbol: 'BTC/USDT',
  base: 'BTC',
  quote: 'USDT',
  baseId: 'BTC',
  quoteId: 'USDT',
  type: 'spot',
  spot: true,
  swap: false,
  contract: false,
  active: true,
  precision: { amount: 1e-8, price: 0.01 },
  limits: {},
};

const CURRENCIES = {
  BTC: { id: 'BTC', code: 'BTC', precision: 1e-8 },
  USDT: { id: 'USDT', code: 'USDT', precision: 0.01 },
};

interface SentRequest {
  path: string;
  body: Record<string, unknown>;
}

let seq = 0;

function attachTransport(ex: any, sent: SentRequest[]) {
  ex.enableRateLimit = false;
  ex.AbortError ??= class extends Error {};
  ex.FetchError ??= class extends Error {};
  ex.fetchImplementationLoading = Promise.resolve();
  ex.fetchImplementation = async (url: string, init: { body?: string }) => {
    const path = new URL(url).pathname.split('/').pop() ?? '';
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    sent.push({ path, body });
    if (path === 'do_my_new_order') {
      return new Response(
        JSON.stringify({
          ok: 'ok',
          data: {
            orderId: '1318485',
            clientOrderId: body.clientOrderId,
            accountId: body.accountId,
            status: 'NEW',
            currency1: body.currency1,
            currency2: body.currency2,
            side: body.side,
            orderType: body.orderType,
            requestedAmountCcy1: body.amountCcy1,
            price: body.price ?? null,
            serverCreateTimestamp: '1729004891628',
          },
        }),
      );
    }
    if (path === 'do_deposit_funds_from_wallet' || path === 'do_withdrawal_funds_to_wallet') {
      return new Response(
        JSON.stringify({
          ok: 'ok',
          data: {
            accountId: body.accountId,
            clientTxId: body.clientTxId,
            currency: body.currency,
            status: 'approved',
          },
        }),
      );
    }
    if (path === 'get_my_account_status_v3') {
      return new Response(
        JSON.stringify({
          ok: 'ok',
          data: {
            balancesPerAccounts: {
              '': { USDT: { balance: '250.5', balanceOnHold: '50.5' } },
              sub1: { USDT: { balance: '80', balanceOnHold: '10' }, BTC: { balance: '0.25', balanceOnHold: '0' } },
            },
          },
        }),
      );
    }
    throw new Error(`unexpected cex endpoint: ${path}`);
  };
}

async function setupCex(subAccount?: string, creds?: { apiKey: string; secret: string }) {
  const sent: SentRequest[] = [];
  const loadMarkets = vi.spyOn(ccxt.cex.prototype, 'loadMarkets').mockImplementation(async function (this: any) {
    this.setMarkets([structuredClone(MARKET)], structuredClone(CURRENCIES));
    return this.markets;
  });

  const config: CCXTInstanceConfig = {
    exchangeId: 'cex',
    marketType: 'spot',
    apiKey: creds?.apiKey ?? `cex-key-${++seq}`,
    secret: creds?.secret ?? 'cex-secret',
    ...(subAccount !== undefined ? { subAccount } : {}),
  };

  try {
    const ex = await getCCXTInstance(config);
    attachTransport(ex, sent);
  } finally {
    loadMarkets.mockRestore();
  }

  const provider = await ccxtProviderFactory.create(config);
  return { provider, sent };
}

afterEach(() => {
  setKeySourcesForTests();
  vi.restoreAllMocks();
});

describe('orders and transfers on CEX.IO (#454)', () => {
  it('sends the sub-account name in accountId on limit and market orders', async () => {
    const { provider, sent } = await setupCex('sub1');

    await provider.trading!.createOrder('BTC/USDT', 'limit', 'buy', 0.01, 50_000);
    await provider.trading!.createOrder('BTC/USDT', 'market', 'sell', 0.02);

    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      path: 'do_my_new_order',
      body: {
        accountId: 'sub1',
        currency1: 'BTC',
        currency2: 'USDT',
        orderType: 'Limit',
        side: 'BUY',
        amountCcy1: '0.01',
        price: '50000',
      },
    });
    expect(sent[1]).toMatchObject({
      path: 'do_my_new_order',
      body: {
        accountId: 'sub1',
        currency1: 'BTC',
        currency2: 'USDT',
        orderType: 'Market',
        side: 'SELL',
        amountCcy1: '0.02',
      },
    });
  });

  it('carries the sub-account from a stored exchange account all the way to the ccxt request', async () => {
    const store = memoryCredentials();
    const keys = masterKeys({ KEYS_MASTER_KEY: '33'.repeat(32) });
    const db = createDbSource(store, () => keys, async () => null, { newId: uuids() });
    setKeySourcesForTests([db]);

    const owner = { kind: 'local', userId: 'u1' } as const;
    const account = await db.create!(owner, {
      exchange: 'cex',
      label: 'CEX Desk',
      apiKey: `cex-stored-${++seq}`,
      secret: 'cex-stored-secret',
      subAccount: 'desk-a',
      readOnly: false,
    });

    const req = await accountRequestForOwner(owner, { account_id: account.id, exchange: 'cex', market: 'spot' }, 'trade');
    expect(req.config.subAccount).toBe('desk-a');

    const sent: SentRequest[] = [];
    const loadMarkets = vi.spyOn(ccxt.cex.prototype, 'loadMarkets').mockImplementation(async function (this: any) {
      this.setMarkets([structuredClone(MARKET)], structuredClone(CURRENCIES));
      return this.markets;
    });
    try {
      const ex = await getCCXTInstance(req.config);
      attachTransport(ex, sent);
    } finally {
      loadMarkets.mockRestore();
    }

    const provider = await ccxtProviderFactory.create(req.config);
    await provider.trading!.createOrder('BTC/USDT', 'limit', 'buy', 0.05, 42_000);
    expect(sent).toMatchObject([{ path: 'do_my_new_order', body: { accountId: 'desk-a', side: 'BUY', price: '42000' } }]);
  });

  it('keeps separate ccxt instances when two accounts share keys but name different sub-accounts', async () => {
    const shared = { apiKey: `cex-shared-${++seq}`, secret: 'cex-shared-secret' };
    const first = await setupCex('sub-alpha', shared);
    const second = await setupCex('sub-beta', shared);

    await first.provider.trading!.createOrder('BTC/USDT', 'limit', 'buy', 0.01, 50_000);
    await second.provider.trading!.createOrder('BTC/USDT', 'limit', 'sell', 0.01, 51_000);

    expect(first.sent).toMatchObject([{ path: 'do_my_new_order', body: { accountId: 'sub-alpha' } }]);
    expect(second.sent).toMatchObject([{ path: 'do_my_new_order', body: { accountId: 'sub-beta' } }]);
  });

  it('refuses an order before anything leaves the server when the account has no sub-account', async () => {
    const { provider, sent } = await setupCex();

    const error = await provider.trading!.createOrder('BTC/USDT', 'limit', 'buy', 0.01, 50_000).then(
      () => null,
      (e: unknown) => e,
    );
    expect(sentOnceError(error, 'orders.place').body).toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('sub-account'),
    });
    expect(sentOnceError(error, 'orders.place').body.outcome).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it('lists main and the sub-account as transfer wallets, reads their balances, and transfers both ways', async () => {
    const { provider, sent } = await setupCex('sub1');

    expect(await provider.transferAccounts!()).toEqual({
      supported: true,
      accounts: [
        { id: 'main', label: 'Main' },
        { id: 'subaccount', label: 'sub1' },
      ],
    });

    expect(await provider.trading!.fetchTransferBalances!('main')).toEqual({ USDT: 200 });
    expect(await provider.trading!.fetchTransferBalances!('subaccount')).toEqual({ USDT: 70, BTC: 0.25 });

    const deposit = await provider.trading!.transfer!({ code: 'USDT', amount: 50, fromAccount: 'main', toAccount: 'subaccount' });
    expect(deposit).toMatchObject({ code: 'USDT', amount: 50, fromAccount: 'main', toAccount: 'subaccount', status: 'ok' });

    const withdraw = await provider.trading!.transfer!({ code: 'USDT', amount: 20, fromAccount: 'subaccount', toAccount: 'main' });
    expect(withdraw).toMatchObject({ code: 'USDT', amount: 20, fromAccount: 'subaccount', toAccount: 'main', status: 'ok' });

    const transfers = sent.filter((r) => r.path.startsWith('do_'));
    expect(transfers).toMatchObject([
      { path: 'do_deposit_funds_from_wallet', body: { accountId: 'sub1', currency: 'USDT', amount: '50' } },
      { path: 'do_withdrawal_funds_to_wallet', body: { accountId: 'sub1', currency: 'USDT', amount: '20' } },
    ]);
  });

  it('reads the balance of the sub-account that orders spend, and the main wallet as funding', async () => {
    const { provider, sent } = await setupCex('sub1');
    expect(await provider.fetchBalance()).toMatchObject({ total: { USDT: 80, BTC: 0.25 }, free: { USDT: 70 } });
    expect(await provider.fetchBalance({ type: 'funding' })).toMatchObject({ total: { USDT: 250.5 }, free: { USDT: 200 } });
    expect(sent.map((r) => r.path)).toEqual(['get_my_account_status_v3', 'get_my_account_status_v3']);
  });

  it('marks transfers unsupported when the CEX.IO account has no sub-account', async () => {
    const { provider } = await setupCex();
    expect(await provider.transferAccounts!()).toEqual({ supported: false, accounts: [] });
  });
});
