import type { CredentialRow } from '../db/repositories';
import type { CredentialStore } from './dbSource';

/** For the specs of this folder: the exchange_credentials table in memory, as repositoryContract.ts describes it. */
export function memoryCredentials(): CredentialStore & { rows: Map<string, CredentialRow> } {
  const rows = new Map<string, CredentialRow>();
  const own = (userId: string, id: string) => {
    const row = rows.get(id);
    return row?.userId === userId ? row : null;
  };
  return {
    rows,
    list: async (userId) => [...rows.values()].filter((r) => r.userId === userId),
    get: async (userId, id) => own(userId, id),
    insert: async (row) => {
      rows.set(row.id, row);
      return row;
    },
    update: async (userId, id, was, patch) => {
      const row = own(userId, id);
      if (!row || row.sealed !== was) return null;
      const next = { ...row, ...patch };
      rows.set(id, next);
      return next;
    },
    delete: async (userId, id) => (own(userId, id) ? rows.delete(id) : false),
    sealedWithOther: async (keyId) => [...rows.values()].filter((r) => r.keyId !== keyId),
  };
}

/** Ids shaped as the database makes them, in order. */
export const uuids = () => {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, '0')}`;
};
