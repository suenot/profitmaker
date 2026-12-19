import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/** One saved document: plain data of a store, with the version of its shape. */
export interface StoredDoc {
  /** Version of the document's shape (DocSpec.version) when it was saved. */
  v: number;
  data: unknown;
  saved_ts_us: number;
  /** Tab that wrote it. */
  tab: string;
}

/** Where documents live: IndexedDB in a browser, memory when it is missing. */
export interface Backend {
  readonly kind: 'indexeddb' | 'memory';
  getDocs(names: readonly string[]): Promise<Map<string, StoredDoc>>;
  /** Writes all entries in one transaction: all or none. */
  putDocs(entries: ReadonlyArray<readonly [string, StoredDoc]>): Promise<void>;
  deleteDocs(names: readonly string[]): Promise<void>;
  getMeta(key: string): Promise<unknown>;
  setMeta(key: string, value: unknown): Promise<void>;
}

interface TerminalDB extends DBSchema {
  docs: { key: string; value: StoredDoc };
  meta: { key: string; value: unknown };
}

export const DB_NAME = 'profitmaker';
const DB_VERSION = 1;

export async function idbBackend(name = DB_NAME): Promise<Backend> {
  const db: IDBPDatabase<TerminalDB> = await openDB<TerminalDB>(name, DB_VERSION, {
    upgrade(d) {
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs');
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    },
  });
  return {
    kind: 'indexeddb',
    async getDocs(names) {
      const tx = db.transaction('docs', 'readonly');
      const values = await Promise.all(names.map((n) => tx.store.get(n)));
      await tx.done;
      const out = new Map<string, StoredDoc>();
      names.forEach((n, i) => {
        const v = values[i];
        if (v) out.set(n, v);
      });
      return out;
    },
    async putDocs(entries) {
      const tx = db.transaction('docs', 'readwrite');
      await Promise.all([...entries.map(([n, doc]) => tx.store.put(doc, n)), tx.done]);
    },
    async deleteDocs(names) {
      const tx = db.transaction('docs', 'readwrite');
      await Promise.all([...names.map((n) => tx.store.delete(n)), tx.done]);
    },
    getMeta: (key) => db.get('meta', key),
    async setMeta(key, value) {
      await db.put('meta', value, key);
    },
  };
}

/** A backend in memory: tests, and browsers that refuse IndexedDB (some private modes). */
export function memoryBackend(): Backend {
  const docs = new Map<string, StoredDoc>();
  const meta = new Map<string, unknown>();
  const copy = <T>(v: T): T => structuredClone(v);
  return {
    kind: 'memory',
    async getDocs(names) {
      const out = new Map<string, StoredDoc>();
      for (const n of names) {
        const v = docs.get(n);
        if (v) out.set(n, copy(v));
      }
      return out;
    },
    async putDocs(entries) {
      for (const [n, doc] of entries) docs.set(n, copy(doc));
    },
    async deleteDocs(names) {
      for (const n of names) docs.delete(n);
    },
    getMeta: async (key) => copy(meta.get(key)),
    async setMeta(key, value) {
      meta.set(key, copy(value));
    },
  };
}

/** IndexedDB, or memory with a warning when the browser refuses it. */
export async function openBackend(): Promise<Backend> {
  try {
    return await idbBackend();
  } catch (err) {
    console.warn('[persist] IndexedDB is unavailable; this tab keeps its state in memory only', err);
    return memoryBackend();
  }
}
