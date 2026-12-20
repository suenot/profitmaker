import { SNAPSHOT_RETENTION_US, type PortfolioSnapshot } from './history';

/**
 * Hourly snapshots of the portfolio total per user, in IndexedDB; in memory
 * where IndexedDB is missing (some private modes, tests). The database is the
 * SolidJS client's own: the React client's snapshots hold a total that counts
 * the spot wallet twice, so its history is not carried over.
 */
export interface SnapshotStore {
  /** Snapshots of userId taken at or after sinceUs, oldest first. */
  list(userId: string, sinceUs: number): Promise<PortfolioSnapshot[]>;
  /** Adds a snapshot and prunes the ones past the retention window. */
  add(userId: string, snapshot: PortfolioSnapshot): Promise<void>;
}

export const SNAPSHOT_DB = 'profitmaker-portfolio-v2';
const STORE = 'snapshots';

interface Row extends PortfolioSnapshot {
  user_id: string;
}

const done = (req: IDBRequest | IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    if ('oncomplete' in req) {
      req.oncomplete = () => resolve();
      req.onerror = () => reject(req.error);
      req.onabort = () => reject(req.error);
    } else {
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    }
  });

const openDb = (idb: IDBFactory): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = idb.open(SNAPSHOT_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: ['user_id', 'ts_us'] });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export function createIdbSnapshotStore(idb: IDBFactory): SnapshotStore {
  let db: Promise<IDBDatabase> | null = null;
  const getDb = () => {
    db ??= openDb(idb).catch((err: unknown) => {
      db = null;
      throw err;
    });
    return db;
  };
  return {
    async list(userId, sinceUs) {
      const tx = (await getDb()).transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll(IDBKeyRange.bound([userId, sinceUs], [userId, Number.MAX_SAFE_INTEGER]));
      await done(req);
      return (req.result as Row[]).map(({ ts_us, total_usd }) => ({ ts_us, total_usd }));
    },
    async add(userId, snapshot) {
      const tx = (await getDb()).transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      store.put({ user_id: userId, ...snapshot } satisfies Row);
      store.delete(IDBKeyRange.bound([userId, 0], [userId, snapshot.ts_us - SNAPSHOT_RETENTION_US], false, true));
      await done(tx);
    },
  };
}

export function createMemorySnapshotStore(): SnapshotStore {
  const rows = new Map<string, PortfolioSnapshot[]>();
  return {
    async list(userId, sinceUs) {
      return (rows.get(userId) ?? []).filter((s) => s.ts_us >= sinceUs).sort((a, b) => a.ts_us - b.ts_us);
    },
    async add(userId, snapshot) {
      const keep = (rows.get(userId) ?? []).filter((s) => s.ts_us !== snapshot.ts_us && s.ts_us >= snapshot.ts_us - SNAPSHOT_RETENTION_US);
      rows.set(userId, [...keep, snapshot]);
    },
  };
}

let shared: SnapshotStore | null = null;

/** The app's snapshot store: IndexedDB when the browser has it, else memory. */
export function snapshotStore(): SnapshotStore {
  shared ??= typeof indexedDB !== 'undefined' ? createIdbSnapshotStore(indexedDB) : createMemorySnapshotStore();
  return shared;
}
