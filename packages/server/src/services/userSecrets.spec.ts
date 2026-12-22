import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rows = new Map<string, string>();
vi.mock('../db', () => ({
  repos: {
    secrets: {
      get: async (userId: string, name: string) => rows.get(`${userId}:${name}`) ?? null,
      put: async (userId: string, name: string, sealed: string) => void rows.set(`${userId}:${name}`, sealed),
      delete: async (userId: string, name: string) => void rows.delete(`${userId}:${name}`),
    },
  },
}));

import { setKeychainStoreForTests } from '../keys/registry';
import { open, seal } from './sealed';
import { clearKeptSecrets, userSecrets } from './userSecrets';
import { userSecretsKey } from './userSecretsConfig';

const KEY = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const VALUE = 'service-key-1234';

beforeEach(() => {
  rows.clear();
  clearKeptSecrets();
  setKeychainStoreForTests(null);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setKeychainStoreForTests(undefined);
});

describe('USER_SECRETS_KEY', () => {
  it('is 32 bytes in hex or base64, or absent', () => {
    expect(userSecretsKey({})).toBeNull();
    expect(userSecretsKey({ USER_SECRETS_KEY: '  ' })).toBeNull();
    const bytes = Buffer.from(KEY, 'hex');
    for (const text of [KEY, KEY.toUpperCase(), bytes.toString('base64'), bytes.toString('base64url')]) {
      expect(userSecretsKey({ USER_SECRETS_KEY: text })!.equals(bytes)).toBe(true);
    }
  });

  it('stops the start when malformed, without repeating the value', () => {
    for (const bad of ['short', KEY.slice(2), `${KEY}ab`, 'correct horse battery staple']) {
      let message = '';
      try {
        userSecretsKey({ USER_SECRETS_KEY: bad });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain('USER_SECRETS_KEY must be 32 random bytes');
      expect(message).not.toContain(bad);
    }
  });
});

describe('sealing', () => {
  const key = Buffer.from(KEY, 'hex');

  it('opens what it sealed, never twice the same text, and does not show the value', () => {
    const a = seal(key, 'u1', 'svc', VALUE);
    const b = seal(key, 'u1', 'svc', VALUE);
    expect(a).not.toBe(b);
    expect(a).not.toContain(VALUE);
    expect(Buffer.from(a.split('.')[2]!, 'base64url').toString('latin1')).not.toContain(VALUE);
    expect(open(key, 'u1', 'svc', a)).toBe(VALUE);
    expect(open(key, 'u1', 'svc', b)).toBe(VALUE);
  });

  it('opens for the same key, user and name only', () => {
    const sealed = seal(key, 'u1', 'svc', VALUE);
    expect(open(Buffer.from(OTHER, 'hex'), 'u1', 'svc', sealed)).toBeNull();
    expect(open(key, 'u2', 'svc', sealed)).toBeNull();
    expect(open(key, 'u1', 'other', sealed)).toBeNull();
  });

  it('refuses a changed or foreign text', () => {
    const [v, iv, body] = seal(key, 'u1', 'svc', VALUE).split('.') as [string, string, string];
    const bytes = Buffer.from(body, 'base64url');
    bytes[0]! ^= 1;
    for (const bad of [`${v}.${iv}.${bytes.toString('base64url')}`, `v2.${iv}.${body}`, `${v}.${iv}`, `${v}.${iv}.${body}.x`, `${v}.${iv}.AAAA`, '', VALUE]) {
      expect(open(key, 'u1', 'svc', bad)).toBeNull();
    }
  });
});

describe('where a secret is kept', () => {
  it('in the database, sealed, when the server has a key', async () => {
    vi.stubEnv('USER_SECRETS_KEY', KEY);
    expect(userSecrets.place()).toBe('database');
    await userSecrets.set('u1', 'svc', VALUE);
    expect([...rows.values()].join()).not.toContain(VALUE);
    expect(await userSecrets.get('u1', 'svc')).toBe(VALUE);
    expect(await userSecrets.get('u2', 'svc')).toBeNull();
    await userSecrets.delete('u1', 'svc');
    expect(rows.size).toBe(0);
    expect(await userSecrets.get('u1', 'svc')).toBeNull();
  });

  it('a row sealed with another key counts as not set and is reported once, without the value', async () => {
    vi.stubEnv('USER_SECRETS_KEY', KEY);
    await userSecrets.set('u1', 'svc', VALUE);
    vi.stubEnv('USER_SECRETS_KEY', OTHER);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await userSecrets.get('u1', 'svc')).toBeNull();
    expect(await userSecrets.get('u1', 'svc')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain(VALUE);
    await userSecrets.set('u1', 'svc', 'new-value-5678');
    expect(await userSecrets.get('u1', 'svc')).toBe('new-value-5678');
  });

  it('in memory, and never in the database, when the server has no key', async () => {
    vi.stubEnv('USER_SECRETS_KEY', '');
    expect(userSecrets.place()).toBe('memory');
    await userSecrets.set('u1', 'svc', VALUE);
    expect(rows.size).toBe(0);
    expect(await userSecrets.get('u1', 'svc')).toBe(VALUE);
    expect(await userSecrets.get('u2', 'svc')).toBeNull();
    clearKeptSecrets();
    expect(await userSecrets.get('u1', 'svc')).toBeNull();
  });

  it('in the keychain of a local install, whatever the key', async () => {
    vi.stubEnv('USER_SECRETS_KEY', KEY);
    const items = new Map<string, string>();
    setKeychainStoreForTests({
      get: async (n) => items.get(n) ?? null,
      set: async (n, v) => void items.set(n, v),
      delete: async (n) => items.delete(n),
    });
    expect(userSecrets.place()).toBe('keychain');
    await userSecrets.set('u1', 'svc', VALUE);
    expect([...items]).toEqual([['secret:u1:svc', VALUE]]);
    expect(rows.size).toBe(0);
    expect(await userSecrets.get('u1', 'svc')).toBe(VALUE);
    await userSecrets.delete('u1', 'svc');
    expect(items.size).toBe(0);
    vi.stubEnv('PROFITMAKER_DEMO', '1');
    expect(userSecrets.place()).toBe('memory');
  });

  it('a keychain that refuses gives advice, not its own words', async () => {
    const refuse = async () => {
      throw new Error('errSecInteractionNotAllowed secret:u1:svc');
    };
    setKeychainStoreForTests({ get: refuse, set: refuse, delete: refuse });
    for (const ask of [() => userSecrets.get('u1', 'svc'), () => userSecrets.set('u1', 'svc', VALUE), () => userSecrets.delete('u1', 'svc')]) {
      await expect(ask()).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE', message: 'The keychain of this computer did not answer. Unlock it and try again.' } });
    }
  });
});
