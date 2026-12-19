import { createStore, flush as commitWrites, reconcile, snapshot, type Store, type StoreSetter } from 'solid-js';
import { randomId } from '../lib/ids';
import type { Backend, StoredDoc } from './backend';
import type { Channel, DocsMessage } from './channel';

/**
 * Documents: stores whose plain data is kept in the browser (IndexedDB), so
 * the terminal starts from its last state before the server answers.
 *
 * - Writes are debounced (`delayMs`, at most `maxDelayMs` while changes keep
 *   coming) and every document changed since the last write goes in one
 *   transaction.
 * - After a write the host tells the other tabs which documents changed; they
 *   read them back and reconcile them into their stores (keyed by `id`), so
 *   untouched items keep their readers.
 * - A tab with unsaved changes of a document ignores the other tabs' version
 *   of it: its own write follows and wins.
 *
 * Solid 2 commits store writes on a microtask: a read of `state` right after
 * `update` still sees the old value, while the next draft already sees the
 * new one. Store actions therefore decide inside the draft.
 */

export interface DocSpec<T extends object> {
  /** Key in the backend; one per document. */
  name: string;
  /** Version of the data shape; a saved document of another version goes through load. */
  version: number;
  initial: () => T;
  /**
   * Turns saved data into T: checks it and migrates older versions. Return
   * undefined to drop it (the document keeps its initial value). Without
   * load, only data of the same version is taken, as it is.
   */
  load?: (data: unknown, version: number) => T | undefined;
}

export interface Doc<T extends object> {
  readonly name: string;
  /** The store: read it in JSX, memos and effects. */
  readonly state: Store<T>;
  /** Change the document with a draft; it is saved and sent to the other tabs. */
  update(fn: (draft: T) => void): void;
  /** Replace the whole document, matching items by id; saved like update. */
  replace(next: T): void;
  /** Back to the initial value; saved. */
  reset(): void;
}

export interface DocHostOptions {
  backend: Backend;
  channel?: Channel | null;
  tabId?: string;
  delayMs?: number;
  maxDelayMs?: number;
  now?: () => number;
}

export interface DocHost {
  readonly backend: Backend;
  readonly tabId: string;
  define<T extends object>(spec: DocSpec<T>): Doc<T>;
  /** Reads every defined document from the backend; call once before the first render. */
  load(): Promise<void>;
  /** Writes the changed documents now; rejects when the backend refuses (they stay pending). */
  flush(): Promise<void>;
  /** Names of documents with changes not yet written. */
  pending(): string[];
  /** Called after documents from another tab were applied. */
  onRemote(fn: (names: string[]) => void): () => void;
  /** Writes on pagehide and when the tab is hidden; returns the remover. */
  flushOnHide(target?: Pick<Window, 'addEventListener' | 'removeEventListener'> & { document?: Document }): () => void;
  dispose(): void;
}

/** createStore with a plain value; documents are data, never functions or derived stores. */
const plainStore = createStore as unknown as <S extends object>(initial: S) => [Store<S>, StoreSetter<S>];

interface Entry {
  spec: DocSpec<object>;
  state: Store<object>;
  set: (fn: (draft: object) => object | void) => void;
}

export function createDocHost(opts: DocHostOptions): DocHost {
  const { backend } = opts;
  const channel = opts.channel ?? null;
  const tabId = opts.tabId ?? randomId('tab-');
  const delayMs = opts.delayMs ?? 150;
  const maxDelayMs = opts.maxDelayMs ?? 1000;
  const now = opts.now ?? Date.now;

  const entries = new Map<string, Entry>();
  const dirty = new Set<string>();
  const remoteListeners = new Set<(names: string[]) => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstDirtyAt = 0;
  let writing: Promise<void> = Promise.resolve();
  let disposed = false;
  /** Local changes per document, so a read from another tab can tell it went stale meanwhile. */
  const localSeq = new Map<string, number>();
  let failures = 0;

  const decode = (spec: DocSpec<object>, stored: StoredDoc | undefined): object | undefined => {
    if (!stored) return undefined;
    try {
      if (spec.load) return spec.load(stored.data, stored.v);
      return stored.v === spec.version && stored.data && typeof stored.data === 'object' ? (stored.data as object) : undefined;
    } catch (err) {
      console.warn(`[persist] dropped the saved "${spec.name}": it could not be read`, err);
      return undefined;
    }
  };

  const apply = (entry: Entry, data: object) => entry.set(reconcile(data, 'id') as (draft: object) => void);

  const schedule = () => {
    if (disposed) return;
    const t = now();
    if (!timer) firstDirtyAt = t;
    if (timer) clearTimeout(timer);
    const wait = Math.max(0, Math.min(delayMs, firstDirtyAt + maxDelayMs - t));
    timer = setTimeout(() => {
      timer = null;
      flushQuietly();
    }, wait);
  };

  const markDirty = (name: string) => {
    dirty.add(name);
    localSeq.set(name, (localSeq.get(name) ?? 0) + 1);
    schedule();
  };

  /** A timer or page-hide write: a failure is already logged and kept pending. */
  const flushQuietly = () => {
    flush().catch(() => undefined);
  };

  async function writeNow(): Promise<void> {
    if (dirty.size === 0) return;
    // Store writes commit on a microtask: commit them before reading.
    commitWrites();
    const names = [...dirty];
    dirty.clear();
    const saved = now() * 1000;
    const batch = names.flatMap((name) => {
      const entry = entries.get(name);
      if (!entry) return [];
      const doc: StoredDoc = { v: entry.spec.version, data: snapshot(entry.state), saved_ts_us: saved, tab: tabId };
      return [[name, doc] as const];
    });
    try {
      await backend.putDocs(batch);
      failures = 0;
      channel?.post({ type: 'docs', names, tab: tabId });
    } catch (err) {
      // Keep the documents pending (newer edits are already in dirty) and try
      // again later, waiting longer after each failure.
      for (const n of names) dirty.add(n);
      failures++;
      console.warn('[persist] could not save the terminal state; it stays in this tab and is retried', err);
      if (!disposed && !timer) {
        timer = setTimeout(
          () => {
            timer = null;
            flushQuietly();
          },
          Math.min(30_000, delayMs * 2 ** failures),
        );
      }
      throw err;
    }
  }

  function flush(): Promise<void> {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    // One write at a time, in order: a later flush waits for the one in flight.
    const next = writing.then(writeNow, writeNow);
    writing = next.catch(() => undefined);
    return next;
  }

  async function onMessage(message: DocsMessage): Promise<void> {
    if (message.tab === tabId || disposed) return;
    const names = message.names.filter((n) => entries.has(n) && !dirty.has(n));
    if (!names.length) return;
    const seqAtRead = new Map(names.map((n) => [n, localSeq.get(n) ?? 0]));
    const stored = await backend.getDocs(names);
    const applied: string[] = [];
    for (const name of names) {
      const entry = entries.get(name);
      // Changed here while reading (saved or not): this tab's version is newer.
      if (!entry || dirty.has(name) || (localSeq.get(name) ?? 0) !== seqAtRead.get(name)) continue;
      const data = decode(entry.spec, stored.get(name));
      if (data) {
        apply(entry, data);
        applied.push(name);
      }
    }
    if (applied.length) {
      commitWrites();
      for (const fn of remoteListeners) fn(applied);
    }
  }

  const unlisten = channel?.listen((m) => void onMessage(m)) ?? (() => undefined);

  return {
    backend,
    tabId,
    define<T extends object>(spec: DocSpec<T>): Doc<T> {
      if (entries.has(spec.name)) throw new Error(`document "${spec.name}" is defined twice`);
      const [state, set] = plainStore(spec.initial());
      entries.set(spec.name, { spec: spec as unknown as DocSpec<object>, state, set: set as Entry['set'] });
      return {
        name: spec.name,
        state,
        update(fn) {
          set((draft) => {
            fn(draft as T);
          });
          markDirty(spec.name);
        },
        replace(next) {
          set(reconcile(next, 'id') as (draft: T) => void);
          markDirty(spec.name);
        },
        reset() {
          set(reconcile(spec.initial(), 'id') as (draft: T) => void);
          markDirty(spec.name);
        },
      };
    },
    async load() {
      const names = [...entries.keys()];
      const stored = await backend.getDocs(names);
      for (const name of names) {
        const entry = entries.get(name)!;
        const data = decode(entry.spec, stored.get(name));
        if (data) apply(entry, data);
      }
      commitWrites();
    },
    flush,
    pending: () => [...dirty],
    onRemote(fn) {
      remoteListeners.add(fn);
      return () => remoteListeners.delete(fn);
    },
    flushOnHide(target = window) {
      const onHide = () => flushQuietly();
      const onVisibility = () => {
        if (target.document?.visibilityState === 'hidden') flushQuietly();
      };
      target.addEventListener('pagehide', onHide);
      target.document?.addEventListener('visibilitychange', onVisibility);
      return () => {
        target.removeEventListener('pagehide', onHide);
        target.document?.removeEventListener('visibilitychange', onVisibility);
      };
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      unlisten();
      channel?.close();
    },
  };
}
