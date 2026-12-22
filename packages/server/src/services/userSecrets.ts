import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { AssetFeedKey } from '@profitmaker/types/contract';
import { repos } from '../db';
import { localKeychainStore } from '../keys/registry';
import { ContractError } from '../market/errors';
import { isDemoMode } from '../providers/demoMode';
import { userSecretsKey } from './userSecretsConfig';

/**
 * Secrets a user gives this server to use on their behalf, such as the API key
 * of a data service (#276). Exchange keys are not among them: those live in the
 * accounts service or the keychain (keys/).
 *
 * Kept in the first of these the server has:
 *   keychain  the OS keychain of a local install
 *   database  sealed with USER_SECRETS_KEY (AES-256-GCM)
 *   memory    this process, until it stops
 *
 * Nothing here is ever answered to a client or written to the log.
 */
export type SecretPlace = AssetFeedKey['kept_in'];

interface Shelf {
  place: SecretPlace;
  get(userId: string, name: string): Promise<string | null>;
  set(userId: string, name: string, value: string): Promise<void>;
  delete(userId: string, name: string): Promise<void>;
}

const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1';

/** The row a value belongs to is sealed in with it, so it cannot be opened as another user's. */
const boundTo = (userId: string, name: string) => Buffer.from(`${userId}:${name}`, 'utf8');

export function seal(key: Buffer, userId: string, name: string, value: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(boundTo(userId, name));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}.${iv.toString('base64url')}.${body.toString('base64url')}`;
}

/** The value, or null when this key does not open it. */
export function open(key: Buffer, userId: string, name: string, sealed: string): string | null {
  const [version, iv, body, rest] = sealed.split('.');
  if (version !== VERSION || !iv || !body || rest !== undefined) return null;
  const bytes = Buffer.from(body, 'base64url');
  if (bytes.length <= TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: TAG_BYTES });
    decipher.setAAD(boundTo(userId, name));
    decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(0, -TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

const kept = new Map<string, string>();
const memory: Shelf = {
  place: 'memory',
  get: async (userId, name) => kept.get(`${userId}:${name}`) ?? null,
  set: async (userId, name, value) => void kept.set(`${userId}:${name}`, value),
  delete: async (userId, name) => void kept.delete(`${userId}:${name}`),
};

let warnedUnreadable = false;
const database = (key: Buffer): Shelf => ({
  place: 'database',
  async get(userId, name) {
    const sealed = await repos.secrets.get(userId, name);
    if (sealed === null) return null;
    const value = open(key, userId, name, sealed);
    if (value === null && !warnedUnreadable) {
      warnedUnreadable = true;
      console.warn('[secrets] a saved user secret does not open with this USER_SECRETS_KEY: it counts as not set until its owner enters it again');
    }
    return value;
  },
  set: (userId, name, value) => repos.secrets.put(userId, name, seal(key, userId, name, value)),
  delete: (userId, name) => repos.secrets.delete(userId, name),
});

const itemName = (userId: string, name: string) => `secret:${userId}:${name}`;
/** The OS says no in its own words, which may name the item: the log and the answer say what to do instead. */
async function fromKeychain<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch {
    throw ContractError.of('UPSTREAM_UNAVAILABLE', 'The keychain of this computer did not answer. Unlock it and try again.');
  }
}

function shelf(): Shelf {
  const store = localKeychainStore();
  if (store) {
    return {
      place: isDemoMode() ? 'memory' : 'keychain',
      get: (userId, name) => fromKeychain(() => store.get(itemName(userId, name))),
      set: (userId, name, value) => fromKeychain(() => store.set(itemName(userId, name), value)),
      delete: async (userId, name) => void (await fromKeychain(() => store.delete(itemName(userId, name)))),
    };
  }
  const key = userSecretsKey();
  return key ? database(key) : memory;
}

export const userSecrets = {
  /** Where this server keeps a secret given to it now. */
  place: (): SecretPlace => shelf().place,
  get: (userId: string, name: string): Promise<string | null> => shelf().get(userId, name),
  set: (userId: string, name: string, value: string): Promise<void> => shelf().set(userId, name, value),
  delete: (userId: string, name: string): Promise<void> => shelf().delete(userId, name),
};

/** Tests: an empty process memory. */
export function clearKeptSecrets(): void {
  kept.clear();
  warnedUnreadable = false;
}
