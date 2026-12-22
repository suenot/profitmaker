import { beforeEach, describe, expect, it, vi } from 'vitest';

let sso: { ssoUserId: string; bearer: string } | null = null;
let answer: { status: number; body: unknown } = { status: 200, body: [] };
const calls: unknown[] = [];

vi.mock('../middleware/requireUser', () => ({
  isLocalPageRequest: () => false,
  getLocalSessionFromRequest: async () => null,
  getSsoContextFromRequest: async () => sso,
  getUserFromRequest: async () => null,
}));
vi.mock('../services/authAccounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/authAccounts')>()),
  proxyMeExchanges: async (args: unknown) => {
    calls.push(args);
    return answer;
  },
}));

const { accountQueries, toExchangeAccount } = await import('./queries');
const { ContractError } = await import('./errors');
const req = new Request('http://x/api/v2/account/list');

beforeEach(() => {
  sso = null;
  answer = { status: 200, body: [] };
  calls.length = 0;
});

describe('accounts.list', () => {
  it('maps auth rows to contract accounts without key material', () => {
    expect(
      toExchangeAccount({
        id: 'a1', exchange: 'binance', label: 'Paper Binance', read_only: false, has_ro_keys: false, owner_user_id: 'u1',
        access_level: 'trade', shared: false, created_at: '2026-12-01T00:00:00.000Z', api_key_suffix: 'E2E1',
      }),
    ).toEqual({
      id: 'a1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false,
      key_suffix: 'E2E1', has_read_key: false, created_ts_us: Date.parse('2026-12-01T00:00:00.000Z') * 1000,
    });
    expect(toExchangeAccount({ id: 'a2', exchange: 'okx', label: '  ' })).toEqual({ id: 'a2', exchange: 'okx', label: null, read_only: false, access_level: null, shared: false });
    expect(toExchangeAccount({ exchange: 'okx' })).toBeNull();
  });

  it('is empty without an SSO sign-in and does not call auth', async () => {
    expect((await accountQueries.list(req)).value).toEqual({ accounts: [] });
    expect(calls).toEqual([]);
  });

  it("lists the caller's accounts with the caller's own token", async () => {
    sso = { ssoUserId: 'u1', bearer: 'jwt' };
    answer = { status: 200, body: [{ id: 'a1', exchange: 'binance', label: 'Main' }, { bad: true }] };
    expect((await accountQueries.list(req)).value.accounts.map((a) => a.id)).toEqual(['a1']);
    expect(calls).toEqual([{ bearer: 'jwt', method: 'GET' }]);
  });

  it('maps refusals and outages of auth to contract errors', async () => {
    sso = { ssoUserId: 'u1', bearer: 'jwt' };
    answer = { status: 401, body: { error: 'expired' } };
    await expect(accountQueries.list(req)).rejects.toMatchObject({ body: { code: 'UNAUTHORIZED' } });
    answer = { status: 503, body: { error: 'down' } };
    const err = await accountQueries.list(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ContractError);
    expect((err as InstanceType<typeof ContractError>).body.code).toBe('UPSTREAM_UNAVAILABLE');
  });
});
