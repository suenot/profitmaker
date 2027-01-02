import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bindEnvAccounts, createEnvSource, readEnvAccounts, type EnvAccountOwner } from './envSource';

const KEY = 'ENVKEY-0123456789';
const SECRET = 'ENVSECRET-abcdefghij';
const dir = mkdtempSync(join(tmpdir(), 'pm-env-accounts-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function accountsFile(content: unknown, mode = 0o600): string {
  const path = join(dir, `${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  chmodSync(path, mode);
  return path;
}

const me: EnvAccountOwner = { userId: 'u1', ssoUserId: 'sso-1' };
const users = (known: Record<string, EnvAccountOwner>, install: EnvAccountOwner | null = null) => ({
  installOwner: async () => install,
  byEmail: async (email: string) => known[email] ?? null,
});
const main = { EXCHANGE__BINANCE_MAIN__API_KEY: KEY, EXCHANGE__BINANCE_MAIN__SECRET: SECRET, EXCHANGE__BINANCE_MAIN__EXCHANGE: 'Binance' };

describe('accounts in the server settings: reading them', () => {
  it('takes an account from variables; it only reads until told otherwise', () => {
    expect(readEnvAccounts({ ...main, PATH: '/bin' })).toEqual([
      { id: 'binance-main', exchange: 'binance', label: 'binance main', owner: null, readOnly: true, keys: { apiKey: KEY, secret: SECRET } },
    ]);
    const full = { ...main, EXCHANGE__BINANCE_MAIN__PASSWORD: 'phrase', EXCHANGE__BINANCE_MAIN__SUB_ACCOUNT: 'sub1', EXCHANGE__BINANCE_MAIN__READ_ONLY: 'false', EXCHANGE__BINANCE_MAIN__OWNER: 'Bot@Example.com', EXCHANGE_ACCOUNTS_OWNER: 'me@example.com' };
    expect(readEnvAccounts(full)[0]).toMatchObject({ owner: 'bot@example.com', readOnly: false, keys: { password: 'phrase', subAccount: 'sub1' } });
    expect(readEnvAccounts({ ...main, EXCHANGE_ACCOUNTS_OWNER: 'Me@Example.com' })[0]).toMatchObject({ owner: 'me@example.com' });
    expect(readEnvAccounts({})).toEqual([]);
  });

  it('takes accounts from a file only its owner can read', () => {
    const accounts = [{ label: 'CEX desk', exchange: 'cex', api_key: KEY, secret: SECRET, password: 'phrase', sub_account: 'sub1', read_only: false }];
    expect(readEnvAccounts({ EXCHANGE_ACCOUNTS_FILE: accountsFile({ accounts }) })).toEqual([
      { id: 'cex-desk', exchange: 'cex', label: 'CEX desk', owner: null, readOnly: false, keys: { apiKey: KEY, secret: SECRET, password: 'phrase', subAccount: 'sub1' } },
    ]);
    expect(() => readEnvAccounts({ EXCHANGE_ACCOUNTS_FILE: accountsFile({ accounts }, 0o644) })).toThrow(/chmod 600/);
    expect(() => readEnvAccounts({ EXCHANGE_ACCOUNTS_FILE: join(dir, 'missing.json') })).toThrow(/ENOENT/);
  });

  it.each([
    ['a half of the key pair missing', { EXCHANGE__A__API_KEY: KEY, EXCHANGE__A__EXCHANGE: 'okx' }, /EXCHANGE__A: api_key and secret/],
    ['no exchange', { EXCHANGE__A__API_KEY: KEY, EXCHANGE__A__SECRET: SECRET }, /EXCHANGE__A: exchange is missing/],
    ['a mistyped field', { ...main, EXCHANGE__BINANCE_MAIN__APIKEY: KEY }, /EXCHANGE__BINANCE_MAIN__APIKEY is not a setting/],
    ['a read_only that is neither', { ...main, EXCHANGE__BINANCE_MAIN__READ_ONLY: KEY }, /must be true or false/],
    ['a key where the exchange goes', { ...main, EXCHANGE__BINANCE_MAIN__EXCHANGE: `${SECRET} ${KEY}` }, /exchange is not an exchange id/],
  ])('stops on %s and quotes no value', (_what, env, message) => {
    expect(() => readEnvAccounts(env)).toThrow(message);
    try {
      readEnvAccounts(env);
    } catch (error) {
      expect(String((error as Error).stack)).not.toMatch(new RegExp(`${KEY}|${SECRET}`));
    }
  });

  it('stops on a broken file and quotes none of it', () => {
    const broken = [`{"accounts": [{"api_key": "${KEY}", "secret": ${SECRET}]}`, { accounts: { api_key: KEY } }, { accounts: [KEY] }, { accounts: [{ label: 'a', exchange: 'okx', api_key: KEY, secret: SECRET, [SECRET]: 1 }] }, { accounts: [{ label: 'a', exchange: 'okx', api_key: KEY, secret: 5 }] }];
    for (const content of broken) {
      let said = '';
      try {
        readEnvAccounts({ EXCHANGE_ACCOUNTS_FILE: accountsFile(content) });
      } catch (error) {
        said = String((error as Error).stack);
      }
      expect(said).toContain('EXCHANGE_ACCOUNTS_FILE');
      expect(said).not.toMatch(new RegExp(`${KEY}|${SECRET}`));
    }
  });

  it('stops on two accounts of one name', () => {
    const accounts = [{ label: 'Binance main', exchange: 'binance', api_key: KEY, secret: SECRET }];
    expect(() => readEnvAccounts({ ...main, EXCHANGE_ACCOUNTS_FILE: accountsFile({ accounts }) })).toThrow(/two exchange accounts .*"binance-main"/);
  });
});

describe('accounts in the server settings: whose they are', () => {
  it('belong to the user of the email, or to the owner of a local install', async () => {
    const [named] = readEnvAccounts({ ...main, EXCHANGE_ACCOUNTS_OWNER: 'me@example.com' });
    expect((await bindEnvAccounts([named!], users({ 'me@example.com': me })))[0]!.owner).toEqual(me);
    const [unnamed] = readEnvAccounts(main);
    expect((await bindEnvAccounts([unnamed!], users({}, me)))[0]!.owner).toEqual(me);
  });

  it('stop the start when nobody has the email, or no owner is named on a shared server', async () => {
    await expect(bindEnvAccounts(readEnvAccounts({ ...main, EXCHANGE_ACCOUNTS_OWNER: 'me@example.com' }), users({}))).rejects.toThrow(/nobody on this server/);
    await expect(bindEnvAccounts(readEnvAccounts(main), users({}))).rejects.toThrow(/EXCHANGE_ACCOUNTS_OWNER/);
  });

  it('serve that user on either sign-in, and nobody else', async () => {
    const accounts = await bindEnvAccounts(readEnvAccounts(main), users({}, me));
    const source = createEnvSource(accounts);
    for (const owner of [{ kind: 'local', userId: 'u1' }, { kind: 'sso', ssoUserId: 'sso-1' }] as const) {
      expect(source.accepts(owner)).toBe(true);
      expect(source.writable(owner)).toBe(false);
      expect(await source.list(owner)).toEqual([{ id: 'env:binance-main', exchange: 'binance', label: 'binance main', read_only: true, access_level: null, shared: false, source: 'env' }]);
      expect(await source.resolve(owner, 'binance-main', 'read')).toEqual({ apiKey: KEY, secret: SECRET });
      await expect(source.resolve(owner, 'binance-main', 'trade')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(source.resolve(owner, 'other', 'read')).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await source.resolve(owner, 'binance-main', 'read', 'binanceusdm')).toMatchObject({ apiKey: KEY });
      await expect(source.resolve(owner, 'binance-main', 'read', 'bybit')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'this account is of binance' });
    }
    for (const owner of [{ kind: 'local', userId: 'u2' }, { kind: 'sso', ssoUserId: 'u1' }] as const) {
      expect(source.accepts(owner)).toBe(false);
      expect(await source.list(owner)).toEqual([]);
      await expect(source.resolve(owner, 'binance-main', 'read')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });

  it('do not reach an SSO user through an account that has no SSO sign-in', async () => {
    const source = createEnvSource(await bindEnvAccounts(readEnvAccounts(main), users({}, { userId: 'u1', ssoUserId: null })));
    expect(source.accepts({ kind: 'sso', ssoUserId: 'null' })).toBe(false);
  });

  it('report sandbox: true only for mk_live_ keys without leaking key material (#505)', async () => {
    const sandboxKey = 'mk_live_env_secret_0001';
    const env = {
      ...main,
      EXCHANGE__SANDBOX_DESK__API_KEY: sandboxKey,
      EXCHANGE__SANDBOX_DESK__SECRET: sandboxKey,
      EXCHANGE__SANDBOX_DESK__EXCHANGE: 'bybit',
    };
    const source = createEnvSource(await bindEnvAccounts(readEnvAccounts(env), users({}, me)));
    const listed = await source.list({ kind: 'local', userId: 'u1' });
    expect(listed.map((a) => [a.id, a.sandbox])).toEqual([
      ['env:binance-main', undefined],
      ['env:sandbox-desk', true],
    ]);
    expect(JSON.stringify(listed)).not.toContain(sandboxKey);
  });
});
