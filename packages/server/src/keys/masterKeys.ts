import { createHash } from 'node:crypto';
import { sealingKey } from '../services/sealed';

/**
 * The keys exchange accounts in this server's database are sealed with:
 *
 *   KEYS_MASTER_KEY           32 random bytes, hex or base64 (openssl rand -hex 32)
 *   KEYS_MASTER_KEY_PREVIOUS  the one before it, only while the rows move to the new
 *                             one (bun run keys:rotate, docs/key-sources.md)
 *
 * They exist only in the server's settings: without them the rows cannot be read.
 */
export interface MasterKey {
  /** Which key sealed a row: the start of a hash of the key, which says nothing about the key itself. */
  id: string;
  key: Buffer;
}
export interface MasterKeys {
  current: MasterKey;
  previous: MasterKey | null;
}

const named = (key: Buffer): MasterKey => ({ id: createHash('sha256').update('keys-master-key:').update(key).digest('hex').slice(0, 16), key });

/** Null when this server keeps no exchange keys in its database. */
export function masterKeys(env: Record<string, string | undefined> = process.env): MasterKeys | null {
  const current = sealingKey('KEYS_MASTER_KEY', env.KEYS_MASTER_KEY);
  const previous = sealingKey('KEYS_MASTER_KEY_PREVIOUS', env.KEYS_MASTER_KEY_PREVIOUS);
  if (!current) {
    if (previous) throw new Error('KEYS_MASTER_KEY_PREVIOUS is set without KEYS_MASTER_KEY');
    return null;
  }
  return { current: named(current), previous: previous && !previous.equals(current) ? named(previous) : null };
}

export const keyById = (keys: MasterKeys, id: string): MasterKey | null => (keys.current.id === id ? keys.current : keys.previous?.id === id ? keys.previous : null);
