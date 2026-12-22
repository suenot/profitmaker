import { beforeAll, describe, expect, it, vi } from 'vitest';
import ccxt from 'ccxt';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';

/**
 * Trading through commands (contract 1.4.0): only an SSO session gets the
 * trade grant, the keys are asked for with trade access, and the demo
 * provider's paper account takes, lists and cancels the orders.
 */

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getUserFromRequest: async (r: Request) => (/^Bearer (token|sso)$/.test(r.headers.get('authorization') ?? '') ? { id: 'u1', email: 'u@x', name: null } : null),
  getSsoContextFromRequest: async (r: Request) => (r.headers.get('authorization') === 'Bearer sso' ? { ssoUserId: 'sso-u1', bearer: 'sso' } : null),
}));

const wants: { credentialId: string; want?: string }[] = [];
vi.mock('../services/authAccounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/authAccounts')>();
  return {
    ...actual,
    fetchCredentials: async (args: { credentialId: string; want?: 'read' | 'trade' }) => {
      wants.push({ credentialId: args.credentialId, want: args.want });
      if (args.credentialId === 'read-only' && args.want === 'trade') throw new actual.AuthAccountsError(403, 'this account can only read', 'read', true);
      return { apiKey: 'k', secret: 's' };
    },
  };
});

const { runCommand } = await import('./routes');
const { providerRegistry } = await import('../providers/registry');
const { createDemoProviderFactory } = await import('../providers/demoProvider');

/** Set by a test: what the exchange throws on every trading call, as ccxt names it. */
let exchangeFails: Error | null = null;

beforeAll(() => {
  const demo = createDemoProviderFactory({ clock: frozenClock(Date.parse('2026-06-01T12:00:00Z') * US_PER_MS) });
  providerRegistry.register({
    ...demo,
    create: async (config) => {
      const inst = await demo.create(config);
      const trading = new Proxy(inst.trading!, {
        get(target, key, self) {
          const value = Reflect.get(target, key, self);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => (exchangeFails ? Promise.reject(exchangeFails) : value.apply(target, args));
        },
      });
      return { ...inst, trading };
    },
  });
});

const as = (who: 'token' | 'sso') => new Request('http://x/api/v2/commands/x', { headers: { authorization: `Bearer ${who}` } });
const order = { account_id: 'paper-1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.01, price: 1000 } as const;

describe('trading commands', () => {
  it("refuses an API token: only a person's own sign-in trades", async () => {
    await expect(runCommand('orders.place', order, as('token'))).rejects.toMatchObject({ body: { code: 'FORBIDDEN', message: 'orders.place needs trade access' } });
    expect(wants).toEqual([]);
  });

  it('refuses to trade for a page that loaded in the other mode, before it asks for the keys (#201)', async () => {
    const page = (mode: string) => new Request('http://x/api/v2/commands/x', { headers: { authorization: 'Bearer sso', 'x-profitmaker-expect-mode': mode } });
    const symbol = { account_id: 'paper-1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;
    // These tests run without PROFITMAKER_DEMO: the server is live.
    await expect(runCommand('orders.place', order, page('demo'))).rejects.toMatchObject({
      body: { code: 'CONFLICT', message: 'This page was loaded while the server ran in demo mode; it now runs live. Reload the page before trading.' },
    });
    await expect(runCommand('orders.cancel', { ...symbol, order_id: '1' }, page('demo'))).rejects.toMatchObject({ body: { code: 'CONFLICT' } });
    await expect(runCommand('orders.place', order, page('paper'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    expect(wants).toEqual([]);
    // Reading stays open: the page still shows its data until it is reloaded.
    await expect(runCommand('account.orders', symbol, page('demo'))).resolves.toBeDefined();
    wants.length = 0;
  });

  it('places, lists and cancels a paper order, asking for the keys with trade access', async () => {
    const placed = await runCommand('orders.place', order, as('sso'));
    const o = placed.value as { id: string; status: string; price: number; side: string; amount: number };
    expect(o).toMatchObject({ status: 'open', price: 1000, side: 'buy', amount: 0.01 });
    expect(wants.at(-1)).toEqual({ credentialId: 'paper-1', want: 'trade' });
    const open = await runCommand('account.orders', { account_id: 'paper-1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }, as('sso'));
    expect((open.value as { orders: { id: string }[] }).orders.map((x) => x.id)).toContain(o.id);
    const canceled = await runCommand('orders.cancel', { account_id: 'paper-1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', order_id: o.id }, as('sso'));
    expect(canceled.value).toMatchObject({ account_id: 'paper-1', order_id: o.id, order: { id: o.id, status: 'canceled' } });
  });

  it('cancels every open order of a symbol and reports each', async () => {
    const a = (await runCommand('orders.place', { ...order, account_id: 'paper-2', price: 900 }, as('sso'))).value as { id: string };
    const b = (await runCommand('orders.place', { ...order, account_id: 'paper-2', price: 950 }, as('sso'))).value as { id: string };
    const out = await runCommand('orders.cancelAll', { account_id: 'paper-2', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }, as('sso'));
    // The paper account may start with resting orders of its own; all of them go.
    const result = out.value as { account_id: string; canceled: string[]; failed: unknown[] };
    expect(result.canceled).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(result.failed).toEqual([]);
    const open = await runCommand('account.orders', { account_id: 'paper-2', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }, as('sso'));
    expect((open.value as { orders: unknown[] }).orders).toEqual([]);
  });

  it('sends the time in force with the order', async () => {
    const placed = (await runCommand('orders.place', { ...order, account_id: 'paper-3', time_in_force: 'GTC' }, as('sso'))).value as { time_in_force: string | null };
    expect(placed.time_in_force).toBe('GTC');
    await expect(runCommand('orders.place', { ...order, time_in_force: 'DAY' }, as('sso'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
  });

  it('sets leverage, to a number and to the published cap (contract 1.6.0)', async () => {
    const base = { account_id: 'paper-4', exchange: 'binance' };
    const five = (await runCommand('account.setLeverage', { ...base, symbols: ['BTC/USDT:USDT'], leverage: 5 }, as('sso'))).value as { results: unknown[] };
    expect(five.results).toEqual([expect.objectContaining({ symbol: 'BTC/USDT:USDT', leverage: 5, success: true })]);
    const max = (await runCommand('account.setLeverage', { ...base, symbols: ['BTC/USDT:USDT'], leverage: 'max' }, as('sso'))).value as { results: unknown[] };
    expect(max.results).toEqual([expect.objectContaining({ leverage: 125, success: true })]);
    const read = (await runCommand('account.leverages', { ...base, symbols: ['BTC/USDT:USDT'] }, as('sso'))).value as { leverages: { leverage: number | null; long_leverage: number | null }[] };
    expect(read.leverages[0]!.leverage ?? read.leverages[0]!.long_leverage).toBe(125);
    await expect(runCommand('account.setLeverage', { ...base, symbols: ['BTC/USDT:USDT'], leverage: 5 }, as('token'))).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
  });

  it('moves funds between two wallets and refuses an unknown wallet', async () => {
    const base = { account_id: 'paper-5', exchange: 'binance' };
    const before = (await runCommand('account.transferBalances', { ...base, wallet: 'funding' }, as('sso'))).value as { balances: { currency: string; free: number }[] };
    const was = before.balances.find((b) => b.currency === 'USDT')?.free ?? 0;
    const out = (await runCommand('account.transfer', { ...base, currency: 'usdt', amount: 10, from: 'spot', to: 'funding' }, as('sso'))).value as { transfer: unknown };
    expect(out.transfer).toMatchObject({ currency: 'USDT', amount: 10, from: 'spot', to: 'funding' });
    const after = (await runCommand('account.transferBalances', { ...base, wallet: 'funding' }, as('sso'))).value as { balances: { currency: string; free: number }[] };
    expect(after.balances.find((b) => b.currency === 'USDT')!.free).toBeCloseTo(was + 10);
    await expect(runCommand('account.transfer', { ...base, currency: 'USDT', amount: 10, from: 'spot', to: 'margin' }, as('sso'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
  });

  it('never invites a second order or transfer when the exchange gave no clear answer (#348)', async () => {
    const symbol = { account_id: 'paper-6', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' } as const;
    const place = () => runCommand('orders.place', { ...order, account_id: 'paper-6' }, as('sso'));
    const transfer = () => runCommand('account.transfer', { account_id: 'paper-6', exchange: 'binance', currency: 'USDT', amount: 10, from: 'spot', to: 'funding' }, as('sso'));
    try {
      exchangeFails = new ccxt.RequestTimeout('binance POST https://api.example/order timed out');
      await expect(place()).rejects.toMatchObject({
        body: { code: 'TIMEOUT', retryable: false, outcome: 'unknown', message: 'The exchange did not answer in time. The order may still have been placed: check the open orders and positions before you place it again.' },
      });
      await expect(transfer()).rejects.toMatchObject({ body: { code: 'TIMEOUT', retryable: false, outcome: 'unknown', message: expect.stringContaining('check both wallets') } });
      // Safe to repeat: a read, a cancel.
      const again = { body: { code: 'TIMEOUT', retryable: true } };
      await expect(runCommand('account.orders', symbol, as('sso'))).rejects.toMatchObject(again);
      await expect(runCommand('orders.cancel', { ...symbol, order_id: '1' }, as('sso'))).rejects.toMatchObject(again);
      // The exchange answered: it is a no.
      exchangeFails = new ccxt.InsufficientFunds('poor');
      const refused = await place().catch((e: unknown) => e);
      expect(refused).toMatchObject({ body: { code: 'INSUFFICIENT_FUNDS', retryable: false } });
      expect(refused).not.toHaveProperty('body.outcome');
    } finally {
      exchangeFails = null;
    }
  });

  it('refuses an account that can only read, and a limit order without a price', async () => {
    await expect(runCommand('orders.place', { ...order, account_id: 'read-only' }, as('sso'))).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    const { price: _price, ...noPrice } = order;
    await expect(runCommand('orders.place', noPrice, as('sso'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
  });

  it('refuses a trigger without its direction, on orders and on proposals (contract 1.9.0)', async () => {
    await expect(runCommand('orders.place', { ...order, type: 'market', price: undefined, trigger_price: 120_000 }, as('sso'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    await expect(runCommand('orders.propose', { ...order, trigger_price: 120_000, wait_s: 0 }, as('sso'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    await expect(runCommand('orders.place', { ...order, post_only: true, trigger_price: 120_000, trigger_when: 'above' }, as('sso'))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
  });
});
