import { idbBackend, memoryBackend, openBackend, type Backend } from '../persist/backend';
import { broadcastChannel } from '../persist/channel';
import { createDocHost, type DocHost } from '../persist/host';
import { seedDefaults } from './defaults';
import { migrateLegacyStorage, type LegacyReport } from './legacy';
import { createStores, type Stores } from './stores';

export type { Stores } from './stores';

export interface AppState {
  host: DocHost;
  stores: Stores;
  legacy: LegacyReport | null;
}

/**
 * Opens the browser storage, moves the React client's data once, and loads
 * every store. A browser with no dashboards or no groups gets the defaults of
 * a new user (`seed: false` skips that, for tests). The page renders after
 * this, from the saved state.
 */
export async function initState(opts: { backend?: Backend; storage?: Storage | null; seed?: boolean } = {}): Promise<AppState> {
  const backend = opts.backend ?? (await openBackend());
  const host = createDocHost({ backend, channel: backend.kind === 'indexeddb' ? broadcastChannel() : null });
  const stores = createStores(host);
  await host.load();
  let legacy: LegacyReport | null = null;
  const storage = opts.storage === undefined ? safeLocalStorage() : opts.storage;
  if (storage) {
    try {
      legacy = await migrateLegacyStorage(host, stores, storage);
    } catch (err) {
      console.warn('[persist] could not move the saved React client state; starting without it', err);
    }
  }
  if (opts.seed !== false) seedDefaults(stores);
  return { host, stores, legacy };
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export { idbBackend, memoryBackend };
