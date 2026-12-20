import { createSignal } from 'solid-js';

/**
 * The AssetFeed API key: one for every AssetFeed widget, kept in this
 * browser's localStorage under the React client's key (so a saved key stays)
 * and sent only to the terminal server, which calls AssetFeed. A save or
 * removal in another tab reaches this one. When storage is blocked the key
 * lives in memory for this page only.
 */

export const API_KEY_STORAGE = 'profitmaker.assetfeed.apiKey';
/** The React client's shared window choice, read once as the default of a widget without its own. */
export const LEGACY_DAYS_STORAGE = 'profitmaker.assetfeed.days';

export function readStored(key: string): string {
  try {
    return typeof localStorage === 'undefined' ? '' : localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeStored(key: string, value: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

const [key, setKey] = createSignal(readStored(API_KEY_STORAGE));

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    // Another tab saved, removed or cleared the key: it wins over a key kept here in memory.
    if (e.key === null || e.key === API_KEY_STORAGE) setKey(readStored(API_KEY_STORAGE));
  });
}

/** The current key; empty when there is none. */
export const apiKey = (): string => key();

/** Saves a key (empty removes it). */
export function storeApiKey(value: string): void {
  writeStored(API_KEY_STORAGE, value);
  setKey(value);
}
