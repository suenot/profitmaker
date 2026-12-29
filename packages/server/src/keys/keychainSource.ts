import { asTsUs, type ExchangeAccount } from '@profitmaker/types/contract';
import { isSandboxKey } from '../services/sandbox';
import { KeyCache } from './keyCache';
import { exchangeId, keyPair, labelOf, onlyOf, readKeys, writeKeys } from './shape';
import { KeyError, type ExchangeKeys, type KeyAccess, type KeyAccountEdit, type KeyOwner, type KeySource, type NewKeyAccount } from './types';

/**
 * The OS keychain of a local install (macOS Keychain, libsecret, Windows
 * Credential Manager) through Bun.secrets. Each account's keys are one item
 * (`account:<id>`); the owner's list of accounts (metadata only) is another
 * (`accounts:<userId>`), as the keychain cannot list items by itself.
 * Keys are read only to sign a request and kept in memory for a short time.
 */

export interface SecretStore {
  /** Where the keys are, when it is not the keychain: shown to the owner. */
  label?: string;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<boolean>;
}

interface BunSecrets {
  get(o: { service: string; name: string }): Promise<string | null>;
  set(o: { service: string; name: string; value: string }): Promise<void>;
  delete(o: { service: string; name: string }): Promise<boolean>;
}

/** Bun.secrets under one service name; null outside Bun or where the OS has no keychain. */
export function bunSecretStore(service: string): SecretStore | null {
  const secrets = (globalThis as { Bun?: { secrets?: BunSecrets } }).Bun?.secrets;
  if (!secrets) return null;
  return {
    get: (name) => secrets.get({ service, name }),
    set: (name, value) => secrets.set({ service, name, value }),
    delete: (name) => secrets.delete({ service, name }),
  };
}

/**
 * Keys kept in this process only, gone when it stops: for a server in demo
 * mode. Its accounts are paper ones, so it never opens the owner's keychain.
 */
export function memorySecretStore(): SecretStore {
  const items = new Map<string, string>();
  return {
    label: "This server's memory (demo mode)",
    get: async (name) => items.get(name) ?? null,
    set: async (name, value) => void items.set(name, value),
    delete: async (name) => items.delete(name),
  };
}

interface Entry {
  id: string;
  exchange: string;
  label: string | null;
  read_only: boolean;
  /**
   * Only ever true. The list and the keys are two items, so an interrupted edit or an older
   * version can leave a name in the keys that the list does not mention: absent means unknown.
   */
  has_sub_account?: true;
  /** Only ever true: the account's API key starts with `mk_live_` and trades on the sandbox. */
  sandbox?: true;
  created_ts_us: number;
}

export interface KeychainOptions {
  ttlMs?: number;
  now?: () => number;
  newId?: () => string;
}

export type KeychainSource = KeySource & { clearCache(): void };

/**
 * The store with its own errors replaced: what the OS says about a failed call
 * may repeat the item, and these errors go on to the page.
 */
function guarded(s: SecretStore): SecretStore {
  const call = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch {
      throw new KeyError('UPSTREAM_UNAVAILABLE', 'The keychain of this computer did not answer. Unlock it and try again.');
    }
  };
  return {
    ...(s.label ? { label: s.label } : {}),
    get: (name) => call(() => s.get(name)),
    set: (name, value) => call(() => s.set(name, value)),
    delete: (name) => call(() => s.delete(name)),
  };
}

export function createKeychainSource(open: () => SecretStore | null, opts: KeychainOptions = {}): KeychainSource {
  const store = () => {
    const s = open();
    return s && guarded(s);
  };
  const now = opts.now ?? Date.now;
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const cache = new KeyCache(opts.ttlMs, now);
  let chain: Promise<unknown> = Promise.resolve();
  // Writes of one index go one after another.
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  };

  const need = (): SecretStore => {
    const s = store();
    if (!s) throw new KeyError('NOT_SUPPORTED', 'the OS keychain is not available on this server');
    return s;
  };
  const userOf = (owner: KeyOwner): string => {
    if (owner.kind !== 'local') throw new KeyError('FORBIDDEN', 'keychain accounts belong to the local install');
    return owner.userId;
  };
  const indexName = (userId: string) => `accounts:${userId}`;
  async function readIndex(s: SecretStore, userId: string): Promise<Entry[]> {
    const raw = await s.get(indexName(userId));
    if (!raw) return [];
    try {
      const list = JSON.parse(raw) as unknown;
      return Array.isArray(list) ? (list.filter((e) => e && typeof e === 'object' && typeof (e as Entry).id === 'string') as Entry[]) : [];
    } catch {
      return [];
    }
  }
  /** `named`: whether a sub-account is among the keys, where they were just written; otherwise the list can only vouch for a stored one. */
  const toAccount = (e: Entry, named: boolean | undefined = e.has_sub_account === true || undefined, sandbox: boolean | undefined = e.sandbox === true): ExchangeAccount => ({
    id: `keychain:${e.id}`,
    exchange: e.exchange,
    label: e.label,
    read_only: e.read_only,
    access_level: null,
    shared: false,
    source: 'keychain',
    ...(named === undefined ? {} : { has_sub_account: named }),
    ...(sandbox ? { sandbox: true } : {}),
    ...(Number.isSafeInteger(e.created_ts_us) && e.created_ts_us >= 0 ? { created_ts_us: asTsUs(e.created_ts_us) } : {}),
  });
  const parseKeys = (raw: string): ExchangeKeys => {
    const keys = readKeys(raw);
    if (!keys) throw new KeyError('UPSTREAM_UNAVAILABLE', 'the keychain item of this account is damaged; add the account again');
    return keys;
  };

  return {
    id: 'keychain',
    get label() {
      return store()?.label ?? "This computer's keychain";
    },
    accepts: (owner) => owner.kind === 'local' && store() !== null,
    writable: (owner) => owner.kind === 'local' && store() !== null,
    async list(owner) {
      if (owner.kind !== 'local') return [];
      const s = store();
      return s ? (await readIndex(s, owner.userId)).map((e) => toAccount(e)) : [];
    },
    async resolve(owner: KeyOwner, localId: string, want: KeyAccess, exchange?: string) {
      const userId = userOf(owner);
      const s = need();
      const entry = (await readIndex(s, userId)).find((e) => e.id === localId);
      if (!entry) throw new KeyError('NOT_FOUND', 'no such keychain account');
      onlyOf(entry.exchange, exchange);
      if (want === 'trade' && entry.read_only) throw new KeyError('FORBIDDEN', 'this account can only read');
      return cache.get(localId, async () => {
        const raw = await s.get(`account:${localId}`);
        if (!raw) throw new KeyError('NOT_FOUND', 'the keychain holds no keys for this account');
        return parseKeys(raw);
      });
    },
    forget: (localId) => cache.forget(localId),
    async create(owner: KeyOwner, input: NewKeyAccount) {
      const userId = userOf(owner);
      const s = need();
      const exchange = exchangeId(input.exchange);
      const keys = keyPair(input);
      const label = labelOf(input.label);
      return serial(async () => {
        const id = newId();
        // The keys first: an index entry never points at nothing.
        await s.set(`account:${id}`, writeKeys(keys));
        const named = keys.subAccount !== undefined;
        const sandbox = isSandboxKey(keys.apiKey);
        const entry: Entry = {
          id,
          exchange,
          label,
          read_only: input.readOnly,
          ...(named ? { has_sub_account: named } : {}),
          ...(sandbox ? { sandbox: true } : {}),
          created_ts_us: now() * 1000,
        };
        try {
          await s.set(indexName(userId), JSON.stringify([...(await readIndex(s, userId)), entry]));
        } catch (error) {
          // Not listed means not reachable: the keys go too, so none stay behind unmanaged.
          await s.delete(`account:${id}`).catch(() => false);
          throw error;
        }
        return toAccount(entry, named, sandbox);
      });
    },
    async update(owner: KeyOwner, localId: string, edit: KeyAccountEdit) {
      const userId = userOf(owner);
      const s = need();
      if (edit.readKey !== undefined) throw new KeyError('NOT_SUPPORTED', 'keychain accounts are not shared, so they need no read-only key');
      const fresh = edit.keys ? keyPair(edit.keys) : null;
      return serial(async () => {
        const list = await readIndex(s, userId);
        const old = list.find((e) => e.id === localId);
        if (!old) throw new KeyError('NOT_FOUND', 'no such keychain account');
        const item = `account:${localId}`;
        let kept: string | null = null;
        let named: boolean | undefined;
        let sandbox: boolean | undefined;
        if (edit.keys || edit.password !== undefined || edit.subAccount !== undefined) {
          kept = await s.get(item);
          // New keys repair a damaged item; a new passphrase or sub-account alone needs the keys it goes with.
          const base = fresh ?? (kept ? parseKeys(kept) : null);
          if (!base) throw new KeyError('NOT_FOUND', 'the keychain holds no keys for this account');
          // Nothing readable to keep of a damaged item: no passphrase or sub-account then.
          const keptKeys = kept ? readKeys(kept) : null;
          const password = edit.password?.trim() ?? keptKeys?.password;
          const subAccount = edit.subAccount?.trim() ?? keptKeys?.subAccount;
          const { apiKey, secret } = base;
          named = !!subAccount;
          sandbox = isSandboxKey(apiKey);
          await s.set(item, writeKeys({ apiKey, secret, ...(password ? { password } : {}), ...(subAccount ? { subAccount } : {}) }));
          cache.forget(localId);
        }
        const { has_sub_account: listed, sandbox: listedSandbox, ...rest } = old;
        const nextSandbox = sandbox ?? listedSandbox;
        const next: Entry = {
          ...rest,
          ...((named ?? listed) ? { has_sub_account: true } : {}),
          ...(nextSandbox ? { sandbox: true } : {}),
          ...(edit.label === undefined ? {} : { label: labelOf(edit.label) }),
          ...(edit.readOnly === undefined ? {} : { read_only: edit.readOnly }),
        };
        try {
          await s.set(indexName(userId), JSON.stringify(list.map((e) => (e.id === localId ? next : e))));
        } catch (error) {
          // The edit is one change: the keys go back to what the list still describes.
          if (kept) await s.set(item, kept).catch(() => undefined);
          cache.forget(localId);
          throw error;
        }
        return toAccount(next, named, nextSandbox === true);
      });
    },
    async remove(owner: KeyOwner, localId: string) {
      const userId = userOf(owner);
      const s = need();
      return serial(async () => {
        const list = await readIndex(s, userId);
        if (!list.some((e) => e.id === localId)) throw new KeyError('NOT_FOUND', 'no such keychain account');
        // The keys go first: if that fails, the account stays listed, so removing it again retries.
        cache.forget(localId);
        await s.delete(`account:${localId}`);
        cache.forget(localId);
        const rest = list.filter((e) => e.id !== localId);
        // The last account gone: no index item stays behind in the keychain.
        if (rest.length) await s.set(indexName(userId), JSON.stringify(rest));
        else await s.delete(indexName(userId));
      });
    },
    clearCache: () => cache.clear(),
  };
}
