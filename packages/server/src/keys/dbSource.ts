import { asTsUs, type ExchangeAccount } from '@profitmaker/types/contract';
import type { CredentialRow, Repositories } from '../db/repositories';
import { isSandboxKey } from '../services/sandbox';
import { open, seal } from '../services/sealed';
import { KeyCache } from './keyCache';
import { keyById, type MasterKeys } from './masterKeys';
import { exchangeId, keyPair, labelOf, onlyOf, readKeys, writeKeys } from './shape';
import { KeyError, type ExchangeKeys, type KeyOwner, type KeySource } from './types';

/**
 * Exchange accounts in this server's own database, for an install with no other
 * place for them. The keys of an account are one text sealed with
 * KEYS_MASTER_KEY (AES-256-GCM); the row they belong to, its exchange and
 * whether it may trade are sealed in with them, so a changed row does not open.
 */
export type CredentialStore = Repositories['credentials'];

export const MAX_DB_ACCOUNTS = 100;

type Bound = Pick<CredentialRow, 'id' | 'userId' | 'exchange' | 'readOnly'>;
const nameOf = (row: Bound) => `exchange_credentials:${row.id}:${row.exchange}:${row.readOnly ? 'read' : 'trade'}`;

export const sealAccount = (keys: MasterKeys, row: Bound, value: ExchangeKeys): Pick<CredentialRow, 'sealed' | 'keyId'> => ({
  sealed: seal(keys.current.key, row.userId, nameOf(row), writeKeys(value)),
  keyId: keys.current.id,
});

/** The keys in a row; null when no key of this server opens it. */
export function openAccount(keys: MasterKeys, row: Bound & Pick<CredentialRow, 'sealed' | 'keyId'>): ExchangeKeys | null {
  const master = keyById(keys, row.keyId);
  const text = master ? open(master.key, row.userId, nameOf(row), row.sealed) : null;
  return text === null ? null : readKeys(text);
}

export interface DbSourceOptions {
  ttlMs?: number;
  now?: () => number;
  newId?: () => string;
}

export type DbSource = KeySource & { clearCache(): void };

export function createDbSource(
  store: CredentialStore,
  keys: () => MasterKeys | null,
  /** The user row of an SSO identity; null when it never signed in here. */
  userOfSso: (ssoUserId: string) => Promise<string | null>,
  opts: DbSourceOptions = {},
): DbSource {
  const now = opts.now ?? Date.now;
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const cache = new KeyCache(opts.ttlMs, now);

  const need = (): MasterKeys => {
    const k = keys();
    if (!k) throw new KeyError('NOT_SUPPORTED', 'this server keeps no exchange accounts in its database');
    return k;
  };
  const userOf = async (owner: KeyOwner): Promise<string> => {
    const id = owner.kind === 'local' ? owner.userId : await userOfSso(owner.ssoUserId);
    if (!id) throw new KeyError('NOT_FOUND', 'no such account');
    return id;
  };
  // An id that is not one of ours never reaches the database: Postgres refuses it with an error of its own.
  const load = async (userId: string, localId: string): Promise<CredentialRow> => {
    const row = /^[0-9a-f-]{36}$/i.test(localId) ? await store.get(userId, localId) : null;
    if (!row) throw new KeyError('NOT_FOUND', 'no such account');
    return row;
  };
  const opened = (row: CredentialRow): ExchangeKeys => {
    const value = openAccount(need(), row);
    if (!value) throw new KeyError('UPSTREAM_UNAVAILABLE', 'this server cannot open the keys of this account: its KEYS_MASTER_KEY changed. Enter the API key again');
    return value;
  };
  /** `value`: the keys of the row, where they are open anyway; without them nothing tells whether a sub-account is among them. */
  const toAccount = (row: CredentialRow, value?: ExchangeKeys): ExchangeAccount => {
    const master = value ? null : keys();
    const sandbox = isSandboxKey((value ?? (master ? openAccount(master, row) : null))?.apiKey);
    return {
      id: `db:${row.id}`,
      exchange: row.exchange,
      label: row.label,
      read_only: row.readOnly,
      access_level: null,
      shared: false,
      source: 'db',
      ...(value ? { has_sub_account: value.subAccount !== undefined } : {}),
      ...(sandbox ? { sandbox: true } : {}),
      created_ts_us: asTsUs(row.createdAtUs),
    };
  };

  return {
    id: 'db',
    label: "This server's database",
    accepts: () => keys() !== null,
    writable: () => keys() !== null,
    async list(owner) {
      const userId = owner.kind === 'local' ? owner.userId : await userOfSso(owner.ssoUserId);
      return userId ? (await store.list(userId)).map((row) => toAccount(row)) : [];
    },
    async resolve(owner, localId, want, exchange) {
      need();
      const row = await load(await userOf(owner), localId);
      onlyOf(row.exchange, exchange);
      if (want === 'trade' && row.readOnly) throw new KeyError('FORBIDDEN', 'this account can only read');
      // The sealed text names the version of the keys: another process may have changed them.
      return cache.get(`${row.id}|${row.sealed}`, async () => opened(row));
    },
    async create(owner, input) {
      const master = need();
      const exchange = exchangeId(input.exchange);
      const value = keyPair(input);
      const userId = await userOf(owner);
      if ((await store.list(userId)).length >= MAX_DB_ACCOUNTS) throw new KeyError('CONFLICT', `at most ${MAX_DB_ACCOUNTS} exchange accounts here; remove one first`);
      const bound: Bound = { id: newId(), userId, exchange, readOnly: input.readOnly };
      const at = now() * 1000;
      return toAccount(await store.insert({ ...bound, label: labelOf(input.label), ...sealAccount(master, bound, value), createdAtUs: at, updatedAtUs: at }), value);
    },
    async update(owner, localId, edit) {
      const master = need();
      if (edit.readKey !== undefined) throw new KeyError('NOT_SUPPORTED', 'accounts kept on this server are not shared, so they need no read-only key');
      const fresh = edit.keys ? keyPair(edit.keys) : null;
      const userId = await userOf(owner);
      const row = await load(userId, localId);
      const bound: Bound = { ...row, readOnly: edit.readOnly ?? row.readOnly };
      const resealed = fresh !== null || edit.password !== undefined || edit.subAccount !== undefined || bound.readOnly !== row.readOnly;
      let sealed = {};
      let value: ExchangeKeys | undefined;
      if (resealed) {
        // New keys repair a row that no longer opens; anything else needs the keys it holds.
        const kept = fresh ? openAccount(master, row) : opened(row);
        const { apiKey, secret } = fresh ?? kept!;
        const password = edit.password?.trim() ?? kept?.password;
        const subAccount = edit.subAccount?.trim() ?? kept?.subAccount;
        value = { apiKey, secret, ...(password ? { password } : {}), ...(subAccount ? { subAccount } : {}) };
        sealed = sealAccount(master, bound, value);
      }
      const next = await store.update(userId, row.id, row.sealed, {
        ...(edit.label === undefined ? {} : { label: labelOf(edit.label) }),
        readOnly: bound.readOnly,
        ...sealed,
        updatedAtUs: now() * 1000,
      });
      if (!next) throw new KeyError('CONFLICT', 'this account was changed or removed meanwhile; try again');
      cache.clear();
      return toAccount(next, value);
    },
    async remove(owner, localId) {
      need();
      const row = await load(await userOf(owner), localId);
      await store.delete(row.userId, row.id);
      cache.clear();
    },
    forget: () => cache.clear(),
    clearCache: () => cache.clear(),
  };
}
