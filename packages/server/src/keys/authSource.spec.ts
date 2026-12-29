import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.AUTH_URL = 'https://auth.test';
  process.env.AUTH_INTERNAL_SECRET = 'internal-test-secret';
});

import { clearCredentialCache } from '../services/authAccounts';
import { authSource } from './authSource';
import { accountGrants, createAccount, keySourcesFor, revokeAccount, shareAccount, updateAccount } from './registry';
import type { KeyOwner } from './types';

const owner: KeyOwner = { kind: 'sso', ssoUserId: 'u1', bearer: 'jwt-u1' };
interface Seen {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
  authorization: string | null;
}
let seen: Seen[];
let answer: (call: Seen) => { status: number; body: unknown };

beforeEach(() => {
  seen = [];
  answer = () => ({ status: 500, body: { error: 'not stubbed' } });
  clearCredentialCache();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call: Seen = {
      method: init.method ?? 'GET',
      path: String(url).replace(/^https?:\/\/[^/]+/, ''),
      body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
      authorization: new Headers(init.headers).get('authorization'),
    };
    seen.push(call);
    const { status, body } = answer(call);
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const NEW = { exchange: ' Binance ', label: ' Main ', apiKey: ' key-abcdef ', secret: ' secret-abcdef ', readOnly: false };

describe('central accounts (auth)', () => {
  it('can be written and shared with a sign-in only', () => {
    expect(keySourcesFor(owner)).toEqual([{ id: 'auth', label: 'MarketMaker account', writable: true, shareable: true }]);
    expect(authSource.writable({ kind: 'sso', ssoUserId: 'u1' })).toBe(false);
    expect(authSource.writable({ kind: 'local', userId: 'me' })).toBe(false);
  });

  it('adds an account on the user\'s own sign-in and answers without the keys', async () => {
    answer = () => ({ status: 201, body: { id: 'c1', exchange: 'binance', label: 'Main', read_only: false, api_key_suffix: 'cdef' } });
    const account = await createAccount(owner, 'auth', { ...NEW, password: ' pass ' });
    expect(seen).toEqual([
      {
        method: 'POST',
        path: '/api/v1/me/exchanges',
        authorization: 'Bearer jwt-u1',
        body: { exchange: 'binance', label: 'Main', api_key: 'key-abcdef', api_secret: 'secret-abcdef', passphrase: 'pass', read_only: false },
      },
    ]);
    expect(account).toEqual({ id: 'c1', exchange: 'binance', label: 'Main', read_only: false, access_level: 'trade', shared: false, key_suffix: 'cdef', has_sub_account: false });
  });

  it('keeps the name of a sub-account there and never repeats it (#491)', async () => {
    const row = { id: 'c1', exchange: 'cex', label: 'Main', read_only: false };
    answer = () => ({ status: 200, body: row });
    expect((await createAccount(owner, 'auth', { ...NEW, exchange: 'cex', subAccount: ' sub1 ' })).has_sub_account).toBe(true);
    expect((await updateAccount(owner, 'auth:c1', { subAccount: ' sub2 ' })).has_sub_account).toBe(true);
    expect((await updateAccount(owner, 'auth:c1', { subAccount: '' })).has_sub_account).toBe(false);
    expect('has_sub_account' in (await updateAccount(owner, 'auth:c1', { label: 'Desk' }))).toBe(false);
    expect(seen.map((call) => call.body?.sub_account)).toEqual(['sub1', 'sub2', '', undefined]);
    expect('sub_account' in seen[3]!.body!).toBe(false);
    answer = () => ({ status: 400, body: { error: 'no sub-account sub1 here' } });
    await expect(createAccount(owner, 'auth', { ...NEW, exchange: 'cex', subAccount: 'sub1' })).rejects.toMatchObject({ message: 'The accounts service refused the change.' });
  });

  it('says what to do when the name is taken, and never repeats a submitted key', async () => {
    answer = () => ({ status: 409, body: { error: 'failed to save credentials (duplicate exchange+label?)' } });
    await expect(createAccount(owner, 'auth', NEW)).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('another name') });
    answer = () => ({ status: 400, body: { error: 'bad key key-abcdef' } });
    await expect(createAccount(owner, 'auth', NEW)).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'The accounts service refused the change.' });
    answer = () => ({ status: 401, body: { error: 'token expired' } });
    await expect(createAccount(owner, 'auth', NEW)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    answer = () => ({ status: 500, body: { error: 'encryption failed for secret-abcdef' } });
    await expect(createAccount(owner, 'auth', NEW)).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', message: expect.not.stringContaining('secret') });
  });

  it('does not take a step in the address for the id of an account', async () => {
    answer = () => ({ status: 200, body: { ok: true } });
    for (const id of ['', '.', '..']) {
      await expect(authSource.remove!(owner, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(authSource.sharing!.revoke(owner, 'c1', id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(seen).toEqual([]);
  });

  it('sends only what an edit changes', async () => {
    answer = () => ({ status: 200, body: { id: 'c/1', exchange: 'okx', label: 'Desk', read_only: true, has_ro_keys: true, api_key_suffix: null } });
    const account = await updateAccount(owner, 'c/1', { label: ' Desk ', readOnly: true });
    expect(seen[0]).toMatchObject({ method: 'PATCH', path: '/api/v1/me/exchanges/c%2F1', body: { label: 'Desk', read_only: true } });
    expect(Object.keys(seen[0]!.body!)).toEqual(['label', 'read_only']);
    expect(account).toEqual({ id: 'c/1', exchange: 'okx', label: 'Desk', read_only: true, access_level: 'trade', shared: false, has_read_key: true });

    await updateAccount(owner, 'auth:c1', { keys: { apiKey: ' k2 ', secret: ' s2 ' }, password: '', readKey: { apiKey: 'rk', secret: 'rs' } });
    expect(seen[1]).toMatchObject({ path: '/api/v1/me/exchanges/c1', body: { api_key: 'k2', api_secret: 's2', passphrase: '', api_key_ro: 'rk', api_secret_ro: 'rs', passphrase_ro: '' } });
    await updateAccount(owner, 'c1', { readKey: null });
    expect(seen[2]!.body).toEqual({ api_key_ro: '', api_secret_ro: '', passphrase_ro: '' });
    await expect(updateAccount(owner, 'c1', {})).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(seen).toHaveLength(3);
  });

  it('reports sandbox: true for mk_live_ keys and passes through sandbox on list without leaking keys (#505)', async () => {
    const sandboxKey = 'mk_live_auth_secret_0001';
    answer = () => ({ status: 201, body: { id: 'c1', exchange: 'binance', label: 'Virtual', read_only: false, api_key_suffix: '0001' } });
    const created = await createAccount(owner, 'auth', { ...NEW, apiKey: ` ${sandboxKey} `, secret: sandboxKey });
    expect(created.sandbox).toBe(true);
    expect(JSON.stringify(created)).not.toContain(sandboxKey);

    answer = () => ({ status: 200, body: { id: 'c1', exchange: 'binance', label: 'Virtual', read_only: false } });
    expect((await updateAccount(owner, 'auth:c1', { keys: { apiKey: 'live-key-1', secret: 'live-secret-1' } })).sandbox).toBeUndefined();
    expect((await updateAccount(owner, 'auth:c1', { keys: { apiKey: sandboxKey, secret: sandboxKey } })).sandbox).toBe(true);

    answer = () => ({
      status: 200,
      body: {
        accounts: [
          { id: 'c1', exchange: 'binance', label: 'Virtual', read_only: false, sandbox: true },
          { id: 'c2', exchange: 'binance', label: 'Live', read_only: false, sandbox: false },
          { id: 'c3', exchange: 'okx', label: 'Other', read_only: false },
        ],
      },
    });
    expect((await authSource.list(owner)).map((a) => [a.id, a.sandbox])).toEqual([
      ['c1', true],
      ['c2', undefined],
      ['c3', undefined],
    ]);
  });

  it('shares an account by email, lists who has it and ends the access', async () => {
    answer = () => ({ status: 201, body: { id: 'g1', credential_id: 'c1', grantee_user_id: 'u2', access_level: 'read' } });
    expect(await shareAccount(owner, 'c1', ' friend@example.com ', 'read')).toEqual({ id: 'g1', email: 'friend@example.com', access_level: 'read' });
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/me/exchanges/c1/grants', body: { grantee_email: 'friend@example.com', access_level: 'read' } });

    answer = () => ({ status: 200, body: [{ id: 'g1', grantee_user_id: 'u2', grantee_email: 'friend@example.com', access_level: 'read', created_at: '2025-12-19T12:00:00.123456Z' }, { broken: true }] });
    expect(await accountGrants(owner, 'c1')).toEqual([{ id: 'g1', email: 'friend@example.com', access_level: 'read', created_ts_us: 1_766_145_600_123_456 }]);

    answer = () => ({ status: 200, body: { ok: true } });
    await revokeAccount(owner, 'c1', 'g1');
    expect(seen[2]).toMatchObject({ method: 'DELETE', path: '/api/v1/me/exchanges/c1/grants/g1' });

    answer = () => ({ status: 404, body: { error: 'grantee user not found' } });
    await expect(shareAccount(owner, 'c1', 'nobody@example.com', 'trade')).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'No MarketMaker user signs in with this email.' });
  });
});

describe('reading a shared account', () => {
  const keys = (want: string) => ({ api_key: `${want}-key`, api_secret: `${want}-secret`, credential_id: 'c1', owner_user_id: 'u9', access_level: want, read_only: want === 'read' });
  const noReadKey = { status: 403, body: { error: 'the owner has not added read-only keys for this account' } };

  it('reads with the trading key when the owner gave trade access and no read-only key', async () => {
    answer = (c) => (c.body?.want === 'trade' ? { status: 200, body: keys('trade') } : noReadKey);
    expect(await authSource.resolve(owner, 'c1', 'read')).toEqual({ apiKey: 'trade-key', secret: 'trade-secret' });
    expect(seen.map((c) => c.body?.want)).toEqual(['read', 'trade']);
    // The next reads do not begin with the same refusal.
    await authSource.resolve(owner, 'c1', 'read');
    expect(seen).toHaveLength(2);
    clearCredentialCache();
    await authSource.resolve(owner, 'c1', 'read');
    expect(seen.map((c) => c.body?.want)).toEqual(['read', 'trade', 'trade']);
  });

  it('gives a person with read access the refusal of the read, not of the trade', async () => {
    answer = (c) => (c.body?.want === 'trade' ? { status: 403, body: { error: 'read-only access: trade keys not available' } } : noReadKey);
    await expect(authSource.resolve(owner, 'c2', 'read')).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'the owner has not added read-only keys for this account' });
  });

  it('asks with the token of the sign-in', async () => {
    answer = () => ({ status: 200, body: keys('read') });
    await authSource.resolve(owner, 'c4', 'read');
    expect(seen[0]!.body).toMatchObject({ requester_user_id: 'u1', want: 'read', user_token: 'jwt-u1' });
  });

  it('does not try the trading key after a refusal another call would get too', async () => {
    answer = () => ({ status: 403, body: { error: 'user token invalid' } });
    await expect(authSource.resolve(owner, 'c5', 'read')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(seen).toHaveLength(1);

    answer = (c) => (c.body?.want === 'trade' ? { status: 200, body: keys('trade') } : noReadKey);
    await authSource.resolve(owner, 'c5', 'read');
    clearCredentialCache();
    seen = [];
    answer = () => ({ status: 429, body: { error: 'too many requests' } });
    await expect(authSource.resolve(owner, 'c5', 'read')).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
    expect(seen.map((c) => c.body?.want)).toEqual(['trade']);
  });

  it('refuses another exchange than the one the service names, also with the trading key', async () => {
    const refusal = { code: 'BAD_REQUEST', message: 'this account is of okx' };
    answer = (c) => (c.body?.want === 'trade' ? { status: 200, body: { ...keys('trade'), exchange: 'okx' } } : noReadKey);
    for (const want of ['read', 'trade'] as const) {
      await expect(authSource.resolve(owner, 'c6', want, 'bybit')).rejects.toMatchObject(refusal);
      expect(await authSource.resolve(owner, 'c6', want, 'okx')).toEqual({ apiKey: 'trade-key', secret: 'trade-secret' });
    }
    // A service that does not name it: nothing to compare.
    clearCredentialCache();
    answer = () => ({ status: 200, body: keys('trade') });
    expect(await authSource.resolve(owner, 'c6', 'trade', 'bybit')).toMatchObject({ apiKey: 'trade-key' });
  });

  it('uses the read-only key when there is one', async () => {
    answer = () => ({ status: 200, body: keys('read') });
    expect(await authSource.resolve(owner, 'c3', 'read')).toEqual({ apiKey: 'read-key', secret: 'read-secret' });
    expect(seen).toHaveLength(1);
  });

  it('passes through sub_account from the accounts service', async () => {
    answer = () => ({ status: 200, body: { ...keys('trade'), exchange: 'cex', sub_account: 'sub1' } });
    expect(await authSource.resolve(owner, 'c7', 'trade', 'cex')).toEqual({ apiKey: 'trade-key', secret: 'trade-secret', subAccount: 'sub1' });
  });
});
