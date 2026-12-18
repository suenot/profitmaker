import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { createEffect, deep, snapshot } from 'solid-js';
import type { LayoutState } from './layout';

interface SpikeDB extends DBSchema {
  kv: { key: string; value: LayoutState };
}

const KEY = 'layout';
let dbPromise: Promise<IDBPDatabase<SpikeDB>> | undefined;

function db(): Promise<IDBPDatabase<SpikeDB>> {
  dbPromise ??= openDB<SpikeDB>('pm-spike', 1, {
    upgrade(d) {
      d.createObjectStore('kv');
    },
  });
  return dbPromise;
}

function isLayout(v: unknown): v is LayoutState {
  return typeof v === 'object' && v !== null && (v as { version?: unknown }).version === 1 && Array.isArray((v as { windows?: unknown }).windows);
}

export async function loadLayout(): Promise<LayoutState | undefined> {
  try {
    const v = await (await db()).get('kv', KEY);
    return isLayout(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export async function saveLayout(value: LayoutState): Promise<void> {
  await (await db()).put('kv', value, KEY);
}

/** Writes the layout after any nested change, debounced; skips the initial value. */
export function persistLayout(layout: LayoutState, delayMs = 150): void {
  createEffect(
    () => deep(layout),
    () => {
      // deep() only tracks; snapshot() gives the plain copy IndexedDB can clone.
      const t = setTimeout(() => void saveLayout(snapshot(layout) as LayoutState), delayMs);
      return () => clearTimeout(t);
    },
    { defer: true },
  );
}
