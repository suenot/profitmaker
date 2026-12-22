import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Elysia } from 'elysia';
import { frozenClock, US_PER_MS } from '@profitmaker/demo-exchange';
import { agentDockSchema, agentTokenSchema, type AgentToken } from '@profitmaker/types/contract';

/**
 * The agent host's part of the server (contract 1.11.0), through the real
 * gate and routes: a session's token reads, proposes, never trades, reaches
 * nothing but commands, and ends when it is revoked or its host stops.
 */

vi.mock('../services/bootstrapUser', () => ({ getBootstrapUser: async () => ({ id: 'owner-1', email: 'owner@local', name: null }) }));
vi.mock('../services/auth', () => ({ validateSession: async () => null }));
vi.mock('../services/ssoAuth', () => ({ getSsoUserFromToken: async () => null, verifySsoToken: async () => null }));
vi.mock('../services/apiToken', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/apiToken')>()),
  matchesApiToken: (t: string) => t === 'api-token',
}));
const shown: { type: string; payload: unknown }[] = [];
vi.mock('../services/uiCommands', () => ({
  dispatchUiCommand: async (p: { type: string; payload: unknown }) => {
    shown.push({ type: p.type, payload: p.payload });
    return { id: 'x', ok: true };
  },
  broadcastUiCommand: () => {},
}));

vi.mock('../services/terminalState', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/terminalState')>()),
  listSettings: async () => ({ theme: 'dark' }),
}));

const { authGate } = await import('../middleware/authGate');
const { agentRoutes } = await import('./agent');
const { commandRoutes } = await import('../commands/routes');
const { setInternalHandler } = await import('../commands/internal');
const { initPageToken } = await import('../local');
const { initAgentHost } = await import('../services/agentHost');
const { agentGrantOf } = await import('../services/agentTokens');
const { setKeychainStoreForTests } = await import('../keys/registry');
const { accountQueries, tradeQueries } = await import('../market/queries');
const { runtimeInfo } = await import('./runtime');
const { providerRegistry } = await import('../providers/registry');
const { createDemoProviderFactory } = await import('../providers/demoProvider');

const PAGE = 'p'.repeat(64);
const KEY = 'k'.repeat(43);
const home = mkdtempSync(join(tmpdir(), 'pm-agent-'));
const hostFile = join(home, 'agent', 'host.json');
const announce = (over: Record<string, unknown> = {}, mode = 0o600) => {
  writeFileSync(hostFile, JSON.stringify({ url: 'http://127.0.0.1:8772', key: KEY, version: '0.1.0', started_ts_us: 1_780_000_000_000_000, ...over }));
  chmodSync(hostFile, mode);
};

const app = new Elysia()
  .onBeforeHandle(authGate)
  .use(commandRoutes)
  .use(agentRoutes)
  .get('/api/modules', () => ({ modules: [] }))
  .get('/api/v2/account/list', () => ({ accounts: [] }));
setInternalHandler((req) => app.handle(req));

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await app.handle(
    new Request(`http://127.0.0.1:8770${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}
const command = (name: string, input: unknown, token: string) => call('POST', `/api/v2/commands/${name}`, token, input);
const mint = async (want: Record<string, unknown>) => (await call('POST', '/api/v2/agent/tokens', KEY, want)).body as AgentToken;

const items = new Map<string, string>();
let accountId = '';
beforeAll(async () => {
  mkdirSync(join(home, 'agent'));
  initPageToken({ PROFITMAKER_PAGE_TOKEN: PAGE }, true);
  initAgentHost(home);
  setKeychainStoreForTests({ get: async (n) => items.get(n) ?? null, set: async (n, v) => void items.set(n, v), delete: async (n) => items.delete(n) });
  providerRegistry.register(createDemoProviderFactory({ clock: frozenClock(Date.parse('2026-06-01T12:00:00Z') * US_PER_MS) }));
  accountId = (await command('accounts.create', { source: 'keychain', exchange: 'binance', label: 'Paper', api_key: 'local-paper-key-1', secret: 'local-paper-secret-1' }, PAGE)).body.id;
});
beforeEach(() => announce());
afterAll(() => {
  initAgentHost(null);
  rmSync(home, { recursive: true, force: true });
});

const order = () => ({ account_id: accountId, exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', side: 'buy', type: 'limit', amount: 0.01, price: 1000 });

describe('the dock', () => {
  it("gives the local page the host's address and a token only the host can check", async () => {
    const res = await call('POST', '/api/v2/agent/dock', PAGE);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const dock = agentDockSchema.parse(res.body);
    expect(dock.url).toBe('http://127.0.0.1:8772');
    const [expires, mac] = dock.token.split('.');
    expect(Number(expires)).toBe(dock.expires_ts_us);
    expect(mac).toBe(createHmac('sha256', KEY).update(`dock:${expires}`).digest('base64url'));
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    // The dock token opens nothing on this server.
    expect((await call('GET', '/api/modules', dock.token)).status).toBe(403);
    expect((await call('POST', '/api/v2/agent/tokens', dock.token, { access: 'read', accounts: false })).status).toBe(403);
  });

  it('refuses everyone but the local page, and says when no host runs', async () => {
    expect((await call('POST', '/api/v2/agent/dock', 'api-token')).status).toBe(403);
    expect((await call('POST', '/api/v2/agent/dock', KEY)).status).toBe(403);
    rmSync(hostFile);
    expect((await call('POST', '/api/v2/agent/dock', PAGE)).body.error.code).toBe('NOT_FOUND');
  });

  it('runtime reports the host while its file is there, private and sane', () => {
    const dock = () => runtimeInfo({ PROFITMAKER_MODE: 'local' }).features.agent_dock;
    expect(dock()).toBe(true);
    expect(runtimeInfo({ PROFITMAKER_MODE: 'selfhost' }).features.agent_dock).toBe(false);
    announce({}, 0o644);
    expect(dock()).toBe(false);
    announce({ url: 'http://evil.example:8772' });
    expect(dock()).toBe(false);
    announce({ key: 'short' });
    expect(dock()).toBe(false);
    rmSync(hostFile);
    expect(dock()).toBe(false);
  });
});

describe('agent tokens', () => {
  it('only the host key makes one, and never with trade access', async () => {
    const token = agentTokenSchema.parse(await mint({ access: 'write', accounts: true, ttl_s: 600 }));
    expect(token).toMatchObject({ access: 'write', accounts: true });
    for (const who of ['api-token', PAGE, token.token, 'x'.repeat(43)]) {
      expect((await call('POST', '/api/v2/agent/tokens', who, { access: 'read', accounts: false })).status).toBe(403);
    }
    expect((await call('POST', '/api/v2/agent/tokens', KEY, { access: 'trade', accounts: true })).status).toBe(400);
    // The key itself opens nothing else.
    expect((await call('GET', '/api/modules', KEY)).status).toBe(403);
    expect((await command('market.ticker', { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }, KEY)).status).toBe(403);
  });

  it('reads the market and the local accounts, never their keys', async () => {
    const { token } = await mint({ access: 'read', accounts: true });
    expect((await command('market.ticker', { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }, token)).status).toBe(200);
    const accounts = await command('accounts.list', {}, token);
    expect(accounts.body.accounts.map((a: { id: string }) => a.id)).toContain(accountId);
    expect(JSON.stringify(accounts.body)).not.toContain('local-paper');
    const balances = await command('account.balances', { account_id: accountId, exchange: 'binance' }, token);
    expect(balances.status).toBe(200);
    expect(JSON.stringify(balances.body)).not.toContain('local-paper');
  });

  it('sees no accounts unless the policy gives them', async () => {
    const { token } = await mint({ access: 'write', accounts: false });
    expect((await command('accounts.list', {}, token)).body).toEqual({ accounts: [] });
    expect((await command('account.balances', { account_id: accountId, exchange: 'binance' }, token)).body.error.code).toBe('FORBIDDEN');
  });

  it('proposes an order and cannot place, confirm or cancel one, or add an account', async () => {
    const { token } = await mint({ access: 'write', accounts: true });
    const proposed = await command('orders.propose', { ...order(), note: 'retest', wait_s: 0 }, token);
    expect(proposed.body.status).toBe('pending');
    expect(shown.at(-1)).toMatchObject({ type: 'propose_order' });
    const id = proposed.body.proposal_id as string;
    for (const [name, input] of [
      ['orders.place', order()],
      ['orders.confirmProposal', { proposal_id: id }],
      ['orders.cancel', { account_id: accountId, exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', order_id: '1' }],
      ['conditional.create', { ...order(), kind: 'stop_loss' }],
      ['accounts.create', { source: 'keychain', exchange: 'binance', api_key: 'a'.repeat(12), secret: 'b'.repeat(12) }],
      ['accounts.update', { account_id: accountId, label: 'mine' }],
      ['accounts.remove', { account_id: accountId }],
      ['accounts.grants', { account_id: accountId }],
      ['accounts.share', { account_id: accountId, email: 'a@example.com', access_level: 'trade' }],
      ['accounts.revoke', { account_id: accountId, grant_id: 'g1' }],
    ] as const) {
      expect((await command(name, input, token)).body.error, name).toMatchObject({ code: 'FORBIDDEN' });
    }
    // Trading keys are refused below the access check as well.
    const asAgent = new Request('http://127.0.0.1:8770/', { headers: { authorization: `Bearer ${token}` } });
    await expect(tradeQueries.place(asAgent, order() as never)).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    await expect(accountQueries.balances(asAgent, { account_id: accountId, exchange: 'binance' })).resolves.toBeTruthy();
    // The owner's page places what the agent proposed.
    expect((await command('orders.confirmProposal', { proposal_id: id }, PAGE)).body).toMatchObject({ status: 'placed' });
  });

  it('a reading session changes nothing and proposes nothing', async () => {
    const { token } = await mint({ access: 'read', accounts: true });
    expect((await command('orders.propose', { ...order(), wait_s: 0 }, token)).body.error.code).toBe('FORBIDDEN');
    expect((await command('settings.set', { key: 'theme', value: 'light' }, token)).body.error.code).toBe('FORBIDDEN');
  });

  it('reaches other routes only through a command', async () => {
    const { token } = await mint({ access: 'write', accounts: true });
    expect((await call('GET', '/api/modules', token)).status).toBe(403);
    expect((await call('GET', '/api/v2/account/list', token)).status).toBe(403);
    expect((await call('POST', '/api/v2/agent/dock', token)).status).toBe(403);
    expect((await command('settings.list', {}, token)).body).toEqual({ settings: { theme: 'dark' } });
  });

  it('ends when revoked, when it expires, and with its host', async () => {
    const revoked = await mint({ access: 'read', accounts: false });
    expect((await call('DELETE', '/api/v2/agent/tokens/self', revoked.token)).body).toEqual({ revoked: true });
    expect((await command('accounts.list', {}, revoked.token)).status).toBe(403);

    const short = await mint({ access: 'read', accounts: false, ttl_s: 60 });
    expect(agentGrantOf(short.token, short.expires_ts_us - 1)).not.toBeNull();
    expect(agentGrantOf(short.token, short.expires_ts_us)).toBeNull();

    const orphan = await mint({ access: 'read', accounts: false });
    announce({ key: 'n'.repeat(43) });
    expect((await command('accounts.list', {}, orphan.token)).status).toBe(403);
    announce();
    // A token does not come back with its host.
    expect((await command('accounts.list', {}, orphan.token)).status).toBe(403);
  });
});
