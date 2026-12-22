import { openAccount, sealAccount, type CredentialStore } from './dbSource';
import type { MasterKeys } from './masterKeys';

/**
 * Seal every account again with the current KEYS_MASTER_KEY. Safe beside a
 * running server and safe to repeat: a row is written only while it still holds
 * what was read, and rows already on the current key are left alone.
 */
export async function rotateCredentials(store: CredentialStore, keys: MasterKeys, now: () => number = Date.now): Promise<{ moved: number; unreadable: number }> {
  let moved = 0;
  let unreadable = 0;
  // An edit meanwhile seals its row with the current key, or leaves it for one more pass.
  for (let pass = 0; pass < 3; pass += 1) {
    const rows = await store.sealedWithOther(keys.current.id);
    unreadable = 0;
    let missed = 0;
    for (const row of rows) {
      const value = openAccount(keys, row);
      if (!value) unreadable += 1;
      else if (await store.update(row.userId, row.id, row.sealed, { ...sealAccount(keys, row, value), updatedAtUs: now() * 1000 })) moved += 1;
      else missed += 1;
    }
    if (missed === 0) break;
  }
  return { moved, unreadable };
}
