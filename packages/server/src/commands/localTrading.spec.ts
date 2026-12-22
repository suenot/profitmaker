import { beforeAll, describe, expect, it, vi } from 'vitest';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';

/**
 * Local trading (contract 1.10.0): the local page's own token trades with
 * accounts whose keys are in the OS keychain; the API token (CLI, MCP, an
 * agent) reads and writes but neither trades nor touches keys.
 */

vi.mock('../services/bootstrapUser', () => ({ getBootstrapUser: async () => ({ id: 'owner-1', email: 'owner@local', name: null }) }));
vi.mock('../services/auth', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/auth')>()), validateSession: async () => null }));
vi.mock('../services/apiToken', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/apiToken')>()),
  matchesApiToken: (t: string) => t === 'api-token',
}));

const { runCommand } = await import('./routes');
const { initPageToken } = await import('../local');
const { setKeychainStoreForTests } = await import('../keys/registry');
const { accountRequestFor } = await import('../market/queries');
const { providerRegistry } = await import('../providers/registry');
const { createDemoProviderFactory } = await import('../providers/demoProvider');

const PAGE = 'p'.repeat(64);
const items = new Map<string, string>();
beforeAll(() => {
  initPageToken({ PROFITMAKER_PAGE_TOKEN: PAGE }, true);
  setKeychainStoreForTests({ get: async (n) => items.get(n) ?? null, set: async (n, v) => void items.set(n, v), delete: async (n) => items.delete(n) });
  providerRegistry.register(createDemoProviderFactory({ clock: frozenClock(Date.parse('2026-06-01T12:00:00Z') * US_PER_MS) }));
});

const as = (token: string) => new Request('http://127.0.0.1:8771/api/v2/commands/x', { headers: { authorization: `Bearer ${token}` } });
const NEW = { source: 'keychain', exchange: 'binance', label: 'Paper', api_key: 'local-paper-key-1', secret: 'local-paper-secret-1' };
const addAccount = async () => ((await runCommand('accounts.create', NEW, as(PAGE))).value as { id: string }).id;

describe('local trading through the keychain', () => {
  it('offers the keychain to the local page only', async () => {
    expect((await runCommand('accounts.sources', {}, as(PAGE))).value).toEqual({ sources: [{ id: 'keychain', label: "This computer's keychain", writable: true }] });
    expect((await runCommand('accounts.sources', {}, as('api-token'))).value).toEqual({ sources: [] });
  });

  it('adds an account from the page, lists it without keys, and refuses the API token', async () => {
    await expect(runCommand('accounts.create', NEW, as('api-token'))).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    const created = (await runCommand('accounts.create', NEW, as(PAGE))).value as { id: string; source: string };
    expect(created).toMatchObject({ exchange: 'binance', label: 'Paper', source: 'keychain' });
    expect(created.id).toMatch(/^keychain:/);
    const listed = await runCommand('accounts.list', {}, as(PAGE));
    expect(JSON.stringify(listed.value)).toContain(created.id);
    expect(JSON.stringify(listed.value)).not.toContain('local-paper-secret-1');
    expect((await runCommand('accounts.list', {}, as('api-token'))).value).toEqual({ accounts: [] });
  });

  it('places a paper order with the keychain keys; the API token cannot trade', async () => {
    const id = await addAccount();
    const order = { account_id: id, exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.01, price: 1000 } as const;
    await expect(runCommand('orders.place', order, as('api-token'))).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    const placed = (await runCommand('orders.place', order, as(PAGE))).value as { status: string };
    expect(placed.status).toBe('open');
    // A conditional order of the local owner fires with the same keys, without a request.
    const req = await accountRequestFor('local:owner-1', { account_id: id, exchange: 'binance', market: 'spot' }, 'trade');
    expect(req.accountId).toBe(id);
    await expect(accountRequestFor('sso-someone', { account_id: id, exchange: 'binance' }, 'read')).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
  });

  it('edits an account from the page only; keychain accounts are not shared', async () => {
    const id = await addAccount();
    await expect(runCommand('accounts.update', { account_id: id, label: 'x' }, as('api-token'))).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    const edited = (await runCommand('accounts.update', { account_id: id, label: 'Desk', read_only: true }, as(PAGE))).value;
    expect(edited).toMatchObject({ id, label: 'Desk', read_only: true });
    await expect(runCommand('accounts.update', { account_id: id, api_key: 'only-the-key' }, as(PAGE))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    await expect(runCommand('accounts.update', { account_id: id }, as(PAGE))).rejects.toMatchObject({ body: { code: 'BAD_REQUEST' } });
    for (const [name, input] of [
      ['accounts.grants', { account_id: id }],
      ['accounts.share', { account_id: id, email: 'a@example.com', access_level: 'read' }],
      ['accounts.revoke', { account_id: id, grant_id: 'g1' }],
    ] as const) {
      await expect(runCommand(name, input, as(PAGE)), name).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    }
  });

  it('removes the account and its keys', async () => {
    const id = await addAccount();
    await runCommand('accounts.remove', { account_id: id }, as(PAGE));
    const left = (await runCommand('accounts.list', {}, as(PAGE))).value as { accounts: { id: string }[] };
    expect(left.accounts.map((a) => a.id)).not.toContain(id);
    expect(items.has(`account:${id.slice('keychain:'.length)}`)).toBe(false);
  });
});
