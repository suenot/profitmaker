import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthenticationError, PermissionDenied } from 'ccxt';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';
import type { ConditionalRow } from '../db/repositories';

/**
 * A self-hosted server without SSO: a person signed in with email and password
 * owns exchange accounts kept by this server (`db`, `env`) and trades with
 * them; the API token and other people do not.
 */

vi.mock('../services/bootstrapUser', () => ({ getBootstrapUser: async () => ({ id: 'owner-1', email: 'default@local', name: null }) }));
vi.mock('../services/apiToken', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/apiToken')>()),
  matchesApiToken: (t: string) => t === 'api-token',
}));
vi.mock('../services/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/auth')>()),
  validateSession: async (t: string) => (t === 'ann' || t === 'bob' ? { id: `user-${t}`, email: `${t}@example.com`, name: null } : null),
}));
const rows = new Map<string, ConditionalRow>();
vi.mock('../db', () => ({
  repos: {
    conditional: {
      countActive: async () => 0,
      create: async (r: Partial<ConditionalRow>) => {
        const row = { ...r, id: `c${rows.size + 1}`, status: 'active', orderId: null, message: null, createdAt: new Date(0), updatedAt: new Date(0), firedAt: null } as ConditionalRow;
        rows.set(row.id, row);
        return row;
      },
    },
  },
}));

const { runCommand } = await import('./routes');
const { setKeySourcesForTests, startKeySources } = await import('../keys/registry');
const { createKeyAudit } = await import('../keys/audit');
const { memoryCredentials } = await import('../keys/testing');
const { ConditionalEngine, setConditionalEngine } = await import('../services/conditional');
const { accountRequestFor } = await import('../market/queries');
const { providerRegistry } = await import('../providers/registry');
const { marketRegistry } = await import('../market');
const { createDemoProviderFactory } = await import('../providers/demoProvider');

const audit: string[] = [];
beforeAll(async () => {
  providerRegistry.register(createDemoProviderFactory({ clock: frozenClock(Date.parse('2026-06-01T12:00:00Z') * US_PER_MS) }));
  await startKeySources(
    { KEYS_MASTER_KEY: '0f'.repeat(32), EXCHANGE__DESK__EXCHANGE: 'binance', EXCHANGE__DESK__API_KEY: 'desk-paper-key-1', EXCHANGE__DESK__SECRET: 'desk-paper-secret-1', EXCHANGE_ACCOUNTS_OWNER: 'bob@example.com' },
    {
      repos: { credentials: memoryCredentials(), users: { findByEmail: async (email: string) => ({ id: `user-${email.split('@')[0]}`, ssoUserId: null }) } as never },
      installOwner: async () => null,
      audit: createKeyAudit((l) => audit.push(`${l.caller} ${l.account_id.split(':')[0]} ${l.want} ${l.ok}`)),
    },
  );
  setConditionalEngine(new ConditionalEngine({ repos: {} as never, watch: () => () => undefined, place: vi.fn(), find: async () => null, notify: () => undefined, hold: () => { throw new Error('no sign-in is held for a key this server keeps'); } }));
});
afterAll(() => {
  setConditionalEngine(null);
  setKeySourcesForTests();
});

const as = (token: string) => new Request('http://x/api/v2/commands/x', { headers: { authorization: `Bearer ${token}` } });
const run = async <T,>(name: Parameters<typeof runCommand>[0], input: unknown, who: string) => (await runCommand(name, input, as(who))).value as T;
const NEW = { source: 'db', exchange: 'binance', label: 'Paper', api_key: 'own-paper-key-1', secret: 'own-paper-secret-1' };
const order = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.01, price: 1000 } as const;
const FORBIDDEN = { body: { code: 'FORBIDDEN' } };

describe('accounts this server keeps, for a person signed in by email', () => {
  it('offers each person their own sources, and the API token none', async () => {
    const db = { id: 'db', label: "This server's database", writable: true };
    expect(await run('accounts.sources', {}, 'ann')).toEqual({ sources: [db] });
    expect(await run('accounts.sources', {}, 'bob')).toEqual({ sources: [{ id: 'env', label: "This server's settings", writable: false }, db] });
    expect(await run('accounts.sources', {}, 'api-token')).toEqual({ sources: [] });
  });

  it('adds an account and trades with it; nobody else can', async () => {
    const { id } = await run<{ id: string }>('accounts.create', NEW, 'ann');
    expect(id).toMatch(/^db:/);
    const mine = JSON.stringify(await run('accounts.list', {}, 'ann'));
    expect(mine).toContain(id);
    expect(mine).not.toMatch(/own-paper-(key|secret)/);
    expect(JSON.stringify(await run('accounts.list', {}, 'bob'))).not.toContain(id);

    expect(await run('orders.place', { ...order, account_id: id }, 'ann')).toMatchObject({ status: 'open' });
    for (const who of ['bob', 'api-token']) {
      await expect(run('orders.place', { ...order, account_id: id }, who)).rejects.toMatchObject({ body: { code: who === 'bob' ? 'NOT_FOUND' : 'FORBIDDEN' } });
    }
    await expect(run('accounts.create', NEW, 'api-token')).rejects.toMatchObject(FORBIDDEN);
    expect(audit).toContain('local:user-ann db trade true');
    expect(audit).toContain('local:user-bob db trade false');
  });

  it("only reads with an account of the server's settings", async () => {
    await expect(run('orders.place', { ...order, account_id: 'env:desk' }, 'bob')).rejects.toMatchObject(FORBIDDEN);
    await expect(run('accounts.update', { account_id: 'env:desk', label: 'x' }, 'bob')).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
  });

  it('keeps a conditional order that needs no held sign-in', async () => {
    const { id } = await run<{ id: string }>('accounts.create', { ...NEW, label: 'Second' }, 'ann');
    const input = { account_id: id, exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 0.01, kind: 'stop_loss', when: 'below', trigger_price: 900, order_type: 'market', reduce_only: false };
    const kept = await run<Record<string, unknown>>('conditional.create', input, 'ann').catch((e: { body?: unknown }) => ({ refused: e.body ?? String(e) }));
    expect(kept).toMatchObject({ status: 'active' });
    expect(rows.get('c1')).toMatchObject({ ssoUserId: 'local:user-ann', accountId: id });
    expect((await accountRequestFor('local:user-ann', { account_id: id, exchange: 'binance', market: 'spot' }, 'trade')).accountId).toBe(id);
    await expect(run('conditional.create', input, 'api-token')).rejects.toMatchObject(FORBIDDEN);
  });

  it('keeps no order for an account whose keys a person confirms, and does not ask for them', async () => {
    const secret = vi.fn(async () => 'own-paper-secret-1');
    const entry = { id: 'e1', name: 'Main', folder: 'profitmaker/binance', username: 'own-paper-key-1', hasPassword: true, hasNotes: false };
    await startKeySources(
      { KEYBOOK_FOLDER: 'profitmaker' },
      { repos: { credentials: memoryCredentials(), users: {} as never }, installOwner: async () => ({ userId: 'user-ann', ssoUserId: null }), keybook: () => ({ find: async () => [entry], secret }) },
    );
    expect(await run('accounts.list', {}, 'ann')).toMatchObject({ accounts: [{ id: 'keybook:e1', attended: true }] });
    const before = rows.size;
    const input = { account_id: 'keybook:e1', exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'sell', amount: 0.01, kind: 'stop_loss', when: 'below', trigger_price: 900, order_type: 'market', reduce_only: false };
    await expect(run('conditional.create', input, 'ann')).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    expect(rows.size).toBe(before);
    expect(secret).not.toHaveBeenCalled();
    expect(await run('orders.place', { ...order, account_id: 'keybook:e1' }, 'ann')).toMatchObject({ symbol: 'BTC/USDT', status: 'open' });
    expect(secret).toHaveBeenCalledExactlyOnceWith('e1', 'password', 'trade on binance, Main');

    // Kept in memory while they work; read again once the exchange refuses them (they may have been corrected since).
    const place = () => run('orders.place', { ...order, account_id: 'keybook:e1' }, 'ann');
    const account = marketRegistry.providers().find((p) => p.account?.placeOrder)!.account!;
    const venue = vi.spyOn(account, 'placeOrder');
    const DENIED = { body: { code: 'EXCHANGE_ACCESS_DENIED' } };
    venue.mockRejectedValueOnce(new PermissionDenied('these keys may not trade this market'));
    await expect(place()).rejects.toMatchObject(DENIED);
    await place();
    expect(secret).toHaveBeenCalledTimes(1);
    venue.mockRejectedValueOnce(new AuthenticationError('invalid api key'));
    await expect(place()).rejects.toMatchObject(DENIED);
    await place();
    expect(secret).toHaveBeenCalledTimes(2);
    venue.mockRestore();
  });
});
