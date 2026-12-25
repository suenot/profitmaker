import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.AUTH_URL = 'https://auth.test';
  process.env.AUTH_INTERNAL_SECRET = 'internal-test-secret';
});

import type { ExchangeAccount } from '@profitmaker/types/contract';
import type { Repositories, UserRow } from '../db/repositories';
import { clearCredentialCache } from '../services/authAccounts';
import { createKeyAudit, type KeyUse } from './audit';
import { KeybookRefused, type Keybook } from './keybookClient';
import { memorySecretStore } from './keychainSource';
import {
  createAccount,
  forgetKeys,
  isAttended,
  keySourcesFor,
  listAccounts,
  needsSsoSignIn,
  removeAccount,
  resolveKeys,
  setKeychainStoreForTests,
  setKeySourcesForTests,
  startKeySources,
  updateAccount,
} from './registry';
import { memoryCredentials } from './testing';
import type { KeyOwner } from './types';

/** Fixture values no answer, error or log line may hold. The fake backends below repeat them in what they say. */
const SECRETS = ['LEAK-api-key-0001', 'LEAK-secret-0002', 'LEAK-phrase-0003', 'LEAK-read-key-0004', 'LEAK-read-secret-0005', 'ab'.repeat(32)];
const [API_KEY, SECRET, PHRASE, READ_KEY, READ_SECRET, MASTER] = SECRETS as [string, string, string, string, string, string];

const me: KeyOwner = { kind: 'local', userId: 'u1' };
const sso: KeyOwner = { kind: 'sso', ssoUserId: 'sso-1', bearer: 'jwt-1' };
const ENV = { EXCHANGE__BOT__API_KEY: API_KEY, EXCHANGE__BOT__SECRET: SECRET, EXCHANGE__BOT__PASSWORD: PHRASE, EXCHANGE__BOT__EXCHANGE: 'okx', EXCHANGE_ACCOUNTS_OWNER: 'me@example.com' };

let store: ReturnType<typeof memoryCredentials>;
let lines: KeyUse[];
let now: number;
let owner: { userId: string; ssoUserId: null } | null;
let keybook: Keybook | null;
const start = (env: Record<string, string>) => {
  const user = { id: 'u1', ssoUserId: 'sso-1' } as UserRow;
  const users = {
    findByEmail: async (email: string) => (email === 'me@example.com' ? user : null),
    findBySsoUserId: async (id: string) => (id === 'sso-1' ? user : null),
  } as unknown as Repositories['users'];
  return startKeySources(env, { repos: { credentials: store, users }, installOwner: async () => owner, keybook: () => keybook, audit: createKeyAudit((l) => lines.push(l), () => now) });
};
const ids = (owner: KeyOwner) => keySourcesFor(owner).map((s) => s.id);

beforeEach(() => {
  owner = null;
  keybook = null;
  store = memoryCredentials();
  lines = [];
  now = 1_000_000;
  clearCredentialCache();
});
afterEach(() => {
  setKeySourcesForTests();
  setKeychainStoreForTests(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('KEY_SOURCES', () => {
  it('unset, offers every source that is configured', async () => {
    await start({});
    expect([ids(me), ids(sso)]).toEqual([[], ['auth']]);
    await start({ KEYS_MASTER_KEY: MASTER, ...ENV });
    expect([ids(me), ids(sso)]).toEqual([['env', 'db'], ['auth', 'env', 'db']]);
    expect(keySourcesFor(me)).toEqual([
      { id: 'env', label: "This server's settings", writable: false },
      { id: 'db', label: "This server's database", writable: true },
    ]);
  });

  it('set, uses the named ones only, in that order', async () => {
    await start({ KEY_SOURCES: ' DB, auth ', KEYS_MASTER_KEY: MASTER, ...ENV });
    expect([ids(me), ids(sso)]).toEqual([['db'], ['db', 'auth']]);
    await start({ KEY_SOURCES: 'env', KEYS_MASTER_KEY: MASTER, ...ENV });
    expect(ids(sso)).toEqual(['env']);
    await expect(createAccount(me, 'db', { exchange: 'okx', label: null, apiKey: API_KEY, secret: SECRET, readOnly: false })).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    await expect(resolveKeys(sso, 'some-central-account', 'read', 'okx')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it.each([
    ['an unknown name', { KEY_SOURCES: 'auth, vault' }, /no key source "vault".*auth, keychain, keybook, env, db/],
    ['db without its key', { KEY_SOURCES: 'db' }, /db needs KEYS_MASTER_KEY/],
    ['env without accounts', { KEY_SOURCES: 'env' }, /env needs accounts/],
    ['keychain on a server', { KEY_SOURCES: 'keychain' }, /keychain needs a local install/],
    ['KeyBook on a server', { KEYBOOK_FOLDER: 'profitmaker' }, /KEYBOOK_FOLDER: keybook needs a local install/],
    ['a bad master key, whatever is used', { KEY_SOURCES: 'auth', KEYS_MASTER_KEY: SECRET }, /KEYS_MASTER_KEY/],
    ['accounts of an email nobody has', { ...ENV, EXCHANGE_ACCOUNTS_OWNER: 'who@example.com' }, /nobody on this server/],
  ])('stops the start on %s', async (_what, env, message) => {
    await expect(start(env)).rejects.toThrow(message);
  });

  it('uses KeyBook on a local install that names its folder there', async () => {
    owner = { userId: 'u1', ssoUserId: null };
    await start({});
    expect(ids(me)).toEqual([]);
    await expect(start({ KEY_SOURCES: 'keybook' })).rejects.toThrow(/keybook needs KEYBOOK_FOLDER/);
    await expect(start({ KEYBOOK_FOLDER: 'profitmaker' })).rejects.toThrow(/KEYBOOK_FOLDER: keybook needs the KeyBook app.*KEYBOOK_BIN/);
    // Another source was asked for: KeyBook is not looked for at all.
    await start({ KEYBOOK_FOLDER: 'profitmaker', KEY_SOURCES: 'db', KEYS_MASTER_KEY: MASTER });
    expect(ids(me)).toEqual(['db']);
    keybook = { find: async () => [], secret: async () => SECRET };
    await start({ KEYBOOK_FOLDER: ' /profitmaker/ ' });
    expect(keySourcesFor(me)).toEqual([{ id: 'keybook', label: 'KeyBook', writable: false }]);
    expect(ids(sso)).toEqual(['auth']);
  });

  it('lists the other accounts while KeyBook is locked, and names it', async () => {
    owner = { userId: 'u1', ssoUserId: null };
    const entry = { id: 'e1', name: 'Main', folder: 'profitmaker/okx', username: API_KEY, hasPassword: true, hasNotes: true };
    let open = false;
    keybook = { find: async () => (open ? [entry] : Promise.reject(new KeybookRefused('locked'))), secret: async () => SECRET };
    const env = { ...ENV, EXCHANGE_ACCOUNTS_OWNER: '', KEYBOOK_FOLDER: 'profitmaker' };
    await start(env);
    const shut = await listAccounts(me);
    expect(shut.accounts.map((a) => a.id)).toEqual(['env:bot']);
    expect(shut.unavailable).toEqual([{ source: 'keybook', label: 'KeyBook', message: expect.stringContaining('locked') }]);
    open = true;
    await start(env);
    const all = await listAccounts(me);
    expect(all.accounts.map((a) => [a.id, a.attended])).toEqual([['keybook:e1', true], ['env:bot', undefined]]);
    expect(all).not.toHaveProperty('unavailable');
    expect([isAttended('keybook:e1'), isAttended('env:bot'), isAttended('central-1')]).toEqual([true, false, false]);
  });

  it('does not take the id of a source that is off for a central account', async () => {
    await start({});
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const id of ['db:00000000-0000-4000-8000-000000000001', 'env:bot', 'keychain:x', 'keybook:x']) {
      expect(needsSsoSignIn(id)).toBe(false);
      await expect(resolveKeys(sso, id, 'trade', 'okx')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(needsSsoSignIn('central-1')).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the audit of key use', () => {
  it('writes every trade and every kind of refusal, and reads once a minute', async () => {
    await start(ENV);
    for (let i = 0; i < 3; i += 1) await resolveKeys(me, 'env:bot', 'read', 'okx');
    for (let i = 0; i < 2; i += 1) await expect(resolveKeys(me, 'env:bot', 'trade', 'okx')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (let i = 0; i < 2; i += 1) await expect(resolveKeys(me, 'env:gone', 'read', 'okx')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await resolveKeys({ ...me, agent: true }, 'env:bot', 'read', 'okx');
    await resolveKeys(sso, 'env:bot', 'read', 'okx');
    now += 60_001;
    await resolveKeys(me, 'env:bot', 'read', 'okx');
    const base = { event: 'keys.resolve', source: 'env', account_id: 'env:bot', want: 'read', caller: 'local:u1', ok: true, ts_us: 1_000_000_000 };
    const refused = { ...base, want: 'trade', ok: false, code: 'FORBIDDEN' };
    expect(lines).toEqual([
      base,
      refused,
      refused,
      { ...base, account_id: 'env:gone', ok: false, code: 'NOT_FOUND' },
      { ...base, agent: true },
      { ...base, caller: 'sso-1' },
      { ...base, ts_us: 1_060_001_000 },
    ]);
  });

  it('refuses another exchange than the account\'s, and writes it down', async () => {
    await start(ENV);
    await expect(resolveKeys(me, 'env:bot', 'trade', 'bybit')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'this account is of okx' });
    expect(lines).toEqual([expect.objectContaining({ account_id: 'env:bot', want: 'trade', ok: false, code: 'BAD_REQUEST' })]);
  });

  it('names a central account by its one id, however it was asked for', async () => {
    await start({});
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ api_key: API_KEY, api_secret: SECRET }), { status: 200 }));
    await resolveKeys(sso, 'central-1', 'trade', 'okx').catch(() => null);
    await resolveKeys(sso, 'auth:central-1', 'trade', 'okx').catch(() => null);
    expect(new Set(lines.map((l) => l.account_id)).size).toBe(1);
    expect(lines).toHaveLength(2);
  });
});

/**
 * One way only: whatever a source is asked, and however it fails, no fixture
 * value may come back in an answer, an error (with its stack and cause) or a
 * log line. Only resolve returns keys, to the server itself.
 */
describe('keys never leave a source but through resolve', () => {
  const FAKE_BACKENDS: Record<string, { owner: KeyOwner; env: Record<string, string>; prepare?: () => void; broken: () => void }> = {
    auth: {
      owner: sso,
      env: {},
      prepare: () =>
        vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
          const row = { id: 'c1', exchange: 'okx', label: 'Main', read_only: false, api_key: API_KEY, api_secret: SECRET, passphrase: PHRASE };
          return new Response(JSON.stringify((init.method ?? 'GET') === 'GET' ? { accounts: [row] } : row), { status: 200 });
        }),
      broken: () => vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: SECRETS.join(' ') }), { status: 500 })),
    },
    keychain: {
      owner: me,
      env: {},
      prepare: () => setKeychainStoreForTests(memorySecretStore()),
      broken: () => {
        const fail = async () => Promise.reject(new Error(SECRETS.join(' ')));
        setKeychainStoreForTests({ get: fail, set: fail, delete: fail });
      },
    },
    keybook: {
      owner: me,
      env: { KEYBOOK_FOLDER: 'profitmaker' },
      prepare: () => {
        owner = { userId: 'u1', ssoUserId: null };
        const entry = { id: 'e1', name: 'Main', folder: 'profitmaker/okx', username: API_KEY, hasPassword: true, hasNotes: true };
        const give = async (_id: string, field: string) => (field === 'notes' ? `passphrase: ${PHRASE}` : SECRET);
        keybook = Object.assign(keybook ?? {}, { find: async () => [entry], secret: give });
      },
      broken: () => {
        const fail = async () => Promise.reject(new KeybookRefused(SECRETS.join(' ')));
        Object.assign(keybook!, { secret: fail });
      },
    },
    env: { owner: me, env: ENV, broken: () => undefined },
    db: {
      owner: me,
      env: { KEYS_MASTER_KEY: MASTER },
      broken: () => {
        for (const [id, row] of store.rows) store.rows.set(id, { ...row, sealed: SECRETS.join('.') });
      },
    },
  };

  it.each(Object.keys(FAKE_BACKENDS))('%s', async (id) => {
    const { owner, env, prepare, broken } = FAKE_BACKENDS[id]!;
    prepare?.();
    const said: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...a) => void said.push(a.map(String).join(' ')));
    await start(env);

    let failures = 0;
    const ask = async <T,>(run: () => Promise<T>): Promise<T | null> => {
      try {
        const answer = await run();
        said.push(JSON.stringify(answer) ?? '');
        return answer;
      } catch (error) {
        failures += 1;
        for (let e: unknown = error; e instanceof Error; e = e.cause) said.push(e.message, String(e.stack), JSON.stringify(e));
        return null;
      }
    };
    const use = (account: string) => ask(async () => void (await resolveKeys(owner, account, 'read', 'okx').then(() => resolveKeys(owner, account, 'trade', 'okx'))));
    const everything = async (account: string) => {
      await ask(() => listAccounts(owner));
      await use(account);
      await ask(() => updateAccount(owner, account, { label: 'New', keys: { apiKey: API_KEY, secret: SECRET }, password: PHRASE }));
      await ask(() => updateAccount(owner, account, { readKey: { apiKey: READ_KEY, secret: READ_SECRET } }));
      forgetKeys(account);
      await use(account);
      await ask(() => createAccount(owner, id, { exchange: `${API_KEY} ${SECRET}`, label: null, apiKey: API_KEY, secret: SECRET, readOnly: false }));
      await ask(() => removeAccount(owner, account));
    };

    const made = (await ask(() => createAccount(owner, id, { exchange: 'okx', label: 'Main', apiKey: API_KEY, secret: SECRET, password: PHRASE, readOnly: false }))) as ExchangeAccount | null;
    const account = made?.id ?? (id === 'keybook' ? 'keybook:e1' : 'env:bot');
    broken();
    await everything(account);
    prepare?.();
    await everything(account);

    expect(failures).toBeGreaterThan(0);
    expect(lines.length).toBeGreaterThan(0);
    const all = [...said, JSON.stringify(lines)].join('\n');
    for (const value of SECRETS) expect(all).not.toContain(value);
  });
});
