import { asTsUs, type ExchangeAccount } from '@profitmaker/types/contract';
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
  created_ts_us: number;
}

const EXCHANGE_ID = /^[a-z0-9][a-z0-9_.-]{1,39}$/;
const CACHE_TTL_MS = 60_000;

export interface KeychainOptions {
  ttlMs?: number;
  now?: () => number;
  newId?: () => string;
  /** One line per keychain read: no key material. */
  audit?: (line: Record<string, unknown>) => void;
}

export type KeychainSource = KeySource & { clearCache(): void };

export function createKeychainSource(store: () => SecretStore | null, opts: KeychainOptions = {}): KeychainSource {
  const ttl = opts.ttlMs ?? CACHE_TTL_MS;
  const now = opts.now ?? Date.now;
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const audit = opts.audit ?? ((line) => console.info(JSON.stringify(line)));
  const cache = new Map<string, { keys: ExchangeKeys; until: number }>();
  /** Grows with each change of kept keys: a read that began before it does not fill the cache with the old ones. */
  let changes = 0;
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
  const toAccount = (e: Entry): ExchangeAccount => ({
    id: `keychain:${e.id}`,
    exchange: e.exchange,
    label: e.label,
    read_only: e.read_only,
    access_level: null,
    shared: false,
    source: 'keychain',
    ...(Number.isSafeInteger(e.created_ts_us) && e.created_ts_us >= 0 ? { created_ts_us: asTsUs(e.created_ts_us) } : {}),
  });
  const parseKeys = (raw: string): ExchangeKeys => {
    try {
      const p = JSON.parse(raw) as Partial<ExchangeKeys>;
      if (typeof p.apiKey !== 'string' || typeof p.secret !== 'string') throw new Error('shape');
      return { apiKey: p.apiKey, secret: p.secret, ...(typeof p.password === 'string' && p.password ? { password: p.password } : {}) };
    } catch {
      throw new KeyError('UPSTREAM_UNAVAILABLE', 'the keychain item of this account is damaged; add the account again');
    }
  };
  const labelOf = (label: string | null | undefined) => (label?.trim() ? label.trim().slice(0, 64) : null);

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
      return s ? (await readIndex(s, owner.userId)).map(toAccount) : [];
    },
    async resolve(owner: KeyOwner, localId: string, want: KeyAccess) {
      const userId = userOf(owner);
      const s = need();
      const entry = (await readIndex(s, userId)).find((e) => e.id === localId);
      if (!entry) throw new KeyError('NOT_FOUND', 'no such keychain account');
      if (want === 'trade' && entry.read_only) throw new KeyError('FORBIDDEN', 'this account can only read');
      const key = `${userId}|${localId}`;
      // Expired keys leave memory on the next read of any account, not only on their own.
      const at = now();
      for (const [k, v] of cache) if (v.until <= at) cache.delete(k);
      const hit = cache.get(key);
      if (hit && hit.until > now()) return hit.keys;
      const before = changes;
      const raw = await s.get(`account:${localId}`);
      audit({ event: 'keys.resolve', source: 'keychain', account_id: `keychain:${localId}`, want, owner: 'local', found: raw !== null, ts_us: now() * 1000 });
      if (!raw) throw new KeyError('NOT_FOUND', 'the keychain holds no keys for this account');
      const keys = parseKeys(raw);
      if (before === changes) cache.set(key, { keys, until: now() + ttl });
      return keys;
    },
    async create(owner: KeyOwner, input: NewKeyAccount) {
      const userId = userOf(owner);
      const s = need();
      const exchange = input.exchange.trim().toLowerCase();
      if (!EXCHANGE_ID.test(exchange)) throw new KeyError('BAD_REQUEST', 'unknown exchange id');
      const apiKey = input.apiKey.trim();
      const secret = input.secret.trim();
      if (!apiKey || !secret) throw new KeyError('BAD_REQUEST', 'an API key and a secret are needed');
      const label = labelOf(input.label);
      return serial(async () => {
        const id = newId();
        const keys: ExchangeKeys = { apiKey, secret, ...(input.password?.trim() ? { password: input.password.trim() } : {}) };
        // The keys first: an index entry never points at nothing.
        await s.set(`account:${id}`, JSON.stringify(keys));
        const entry: Entry = { id, exchange, label, read_only: input.readOnly, created_ts_us: now() * 1000 };
        try {
          await s.set(indexName(userId), JSON.stringify([...(await readIndex(s, userId)), entry]));
        } catch (error) {
          // Not listed means not reachable: the keys go too, so none stay behind unmanaged.
          await s.delete(`account:${id}`).catch(() => false);
          throw error;
        }
        return toAccount(entry);
      });
    },
    async update(owner: KeyOwner, localId: string, edit: KeyAccountEdit) {
      const userId = userOf(owner);
      const s = need();
      if (edit.readKey !== undefined) throw new KeyError('NOT_SUPPORTED', 'keychain accounts are not shared, so they need no read-only key');
      if (edit.keys && (!edit.keys.apiKey.trim() || !edit.keys.secret.trim())) throw new KeyError('BAD_REQUEST', 'an API key and a secret are needed');
      return serial(async () => {
        const list = await readIndex(s, userId);
        const old = list.find((e) => e.id === localId);
        if (!old) throw new KeyError('NOT_FOUND', 'no such keychain account');
        const item = `account:${localId}`;
        let kept: string | null = null;
        if (edit.keys || edit.password !== undefined) {
          kept = await s.get(item);
          // New keys repair a damaged item; a new passphrase alone needs the keys it goes with.
          const base = edit.keys ? { apiKey: edit.keys.apiKey.trim(), secret: edit.keys.secret.trim() } : kept ? parseKeys(kept) : null;
          if (!base) throw new KeyError('NOT_FOUND', 'the keychain holds no keys for this account');
          let password = edit.password?.trim();
          if (password === undefined && kept) {
            try {
              password = parseKeys(kept).password;
            } catch {
              // Nothing readable to keep.
            }
          }
          const { apiKey, secret } = base;
          await s.set(item, JSON.stringify({ apiKey, secret, ...(password ? { password } : {}) } satisfies ExchangeKeys));
          changes += 1;
          cache.delete(`${userId}|${localId}`);
        }
        const next: Entry = { ...old, ...(edit.label === undefined ? {} : { label: labelOf(edit.label) }), ...(edit.readOnly === undefined ? {} : { read_only: edit.readOnly }) };
        try {
          await s.set(indexName(userId), JSON.stringify(list.map((e) => (e.id === localId ? next : e))));
        } catch (error) {
          // The edit is one change: the keys go back to what the list still describes.
          if (kept) await s.set(item, kept).catch(() => undefined);
          changes += 1;
          cache.delete(`${userId}|${localId}`);
          throw error;
        }
        return toAccount(next);
      });
    },
    async remove(owner: KeyOwner, localId: string) {
      const userId = userOf(owner);
      const s = need();
      return serial(async () => {
        const list = await readIndex(s, userId);
        if (!list.some((e) => e.id === localId)) throw new KeyError('NOT_FOUND', 'no such keychain account');
        // The keys go first: if that fails, the account stays listed, so removing it again retries.
        cache.delete(`${userId}|${localId}`);
        await s.delete(`account:${localId}`);
        changes += 1;
        cache.delete(`${userId}|${localId}`);
        const rest = list.filter((e) => e.id !== localId);
        // The last account gone: no index item stays behind in the keychain.
        if (rest.length) await s.set(indexName(userId), JSON.stringify(rest));
        else await s.delete(indexName(userId));
      });
    },
    clearCache: () => cache.clear(),
  };
}
