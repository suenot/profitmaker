import { beforeAll, describe, expect, it, vi } from 'vitest';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';
import { balancesSchema, ledgerSchema, leverageMarketsSchema, leveragesSchema, transferBalancesSchema, transferWalletsSchema } from '@profitmaker/types/contract';

/**
 * Account reads through commands (contract 1.5.0): the wallet of
 * account.balances reaches the exchange, and account.ledger lists the
 * balance movements of the demo provider's paper account.
 */

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getUserFromRequest: async (r: Request) => (r.headers.get('authorization') === 'Bearer sso' ? { id: 'u1', email: 'u@x', name: null } : null),
  getSsoContextFromRequest: async (r: Request) => (r.headers.get('authorization') === 'Bearer sso' ? { ssoUserId: 'sso-u1', bearer: 'sso' } : null),
}));

vi.mock('../services/authAccounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/authAccounts')>();
  return { ...actual, fetchCredentials: async () => ({ apiKey: 'k', secret: 's' }) };
});

const { runCommand } = await import('./routes');
const { providerRegistry } = await import('../providers/registry');
const { createDemoProviderFactory } = await import('../providers/demoProvider');

beforeAll(() => {
  providerRegistry.register(createDemoProviderFactory({ clock: frozenClock(Date.parse('2026-06-01T12:00:00Z') * US_PER_MS) }));
});

const sso = () => new Request('http://x/api/v2/commands/x', { headers: { authorization: 'Bearer sso' } });
const acc = { account_id: 'paper-acc', exchange: 'binance' } as const;
const run = async (name: string, input: Record<string, unknown>) => (await runCommand(name, input, sso())).value;

describe('account commands', () => {
  it('reads the wallet asked for, and the wallet of the market without one', async () => {
    const spot = balancesSchema.parse(await run('account.balances', { ...acc, market: 'spot' }));
    const funding = balancesSchema.parse(await run('account.balances', { ...acc, market: 'spot', wallet: 'funding' }));
    const futures = balancesSchema.parse(await run('account.balances', { ...acc, market: 'futures' }));
    const future = balancesSchema.parse(await run('account.balances', { ...acc, market: 'spot', wallet: 'future' }));
    expect(spot.wallet).toBeNull();
    expect(funding.wallet).toBe('funding');
    // The futures market reads the same wallet as wallet=future, and neither is the spot one.
    expect(future.balances).toEqual(futures.balances);
    expect(JSON.stringify(funding.balances)).not.toBe(JSON.stringify(spot.balances));
    expect(JSON.stringify(futures.balances)).not.toBe(JSON.stringify(spot.balances));
  });

  it('refuses a wallet the paper account does not have', async () => {
    await expect(run('account.balances', { ...acc, wallet: 'margin' })).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
  });

  it('lists balance movements oldest first, per wallet and currency', async () => {
    const all = ledgerSchema.parse(await run('account.ledger', { ...acc, market: 'spot' }));
    expect(all.account_id).toBe('paper-acc');
    expect(all.entries.length).toBeGreaterThan(0);
    const times = all.entries.map((e) => e.ts_us);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(all.entries.map((e) => e.wallet))).toEqual(new Set(['spot']));
    for (const e of all.entries) expect(e.direction === 'in' || e.direction === 'out').toBe(true);
    const usdt = ledgerSchema.parse(await run('account.ledger', { ...acc, market: 'spot', currency: 'usdt', limit: 5 }));
    expect(usdt.entries.length).toBeGreaterThan(0);
    expect(usdt.entries.length).toBeLessThanOrEqual(5);
    expect(usdt.entries.every((e) => e.currency === 'USDT')).toBe(true);
    const fut = ledgerSchema.parse(await run('account.ledger', { ...acc, market: 'spot', wallet: 'future' }));
    expect(fut.entries.every((e) => e.wallet === 'future')).toBe(true);
  });

  it('reads leverage bounds and settings (contract 1.6.0)', async () => {
    const markets = leverageMarketsSchema.parse(await run('account.leverageMarkets', { ...acc }));
    expect(markets.markets.length).toBeGreaterThan(0);
    const btc = markets.markets.find((m) => m.symbol === 'BTC/USDT:USDT')!;
    expect(btc).toMatchObject({ market_type: 'swap', max_leverage: 125 });
    const set = leveragesSchema.parse(await run('account.leverages', { ...acc, symbols: ['BTC/USDT:USDT'] }));
    expect(set.leverages.map((l) => l.symbol)).toEqual(['BTC/USDT:USDT']);
  });

  it('lists the transfer wallets and the free amounts of one', async () => {
    const w = transferWalletsSchema.parse(await run('account.transferWallets', acc));
    expect(w.supported).toBe(true);
    expect(w.wallets.map((x) => x.id)).toEqual(expect.arrayContaining(['spot', 'funding']));
    const b = transferBalancesSchema.parse(await run('account.transferBalances', { ...acc, wallet: 'spot' }));
    expect(b.balances.find((x) => x.currency === 'USDT')!.free).toBeGreaterThan(0);
  });
});
