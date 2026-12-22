import { createSignal } from 'solid-js';
import type { AssetFeedKey } from '@profitmaker/types/contract';
import { ApiError } from '../../server/http';
import type { Bus } from '../../sync/bus';

/**
 * The AssetFeed API key of the user, one for every AssetFeed widget. The
 * terminal server keeps it and calls AssetFeed with it: the page learns only
 * whether there is one (#276). Before 3.67.0 the key was in this browser's
 * localStorage; such a key is given to the server once and deleted here.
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

function dropStoredKey(): void {
  try {
    localStorage.removeItem(API_KEY_STORAGE);
  } catch {
    // Storage is blocked: nothing was read from it either.
  }
}

export interface KeyState {
  /**
   * loading     not answered yet
   * none, set   what the server has
   * old_server  a server before 3.67.0, which cannot keep a key
   * signed_out  the server does not accept the session
   * error       no answer to go by; `message` says why
   */
  status: 'loading' | 'none' | 'set' | 'old_server' | 'signed_out' | 'error';
  keptIn: AssetFeedKey['kept_in'] | null;
  message: string | null;
  /** Grows when the key may be another one: what was asked with the old key is asked again. */
  revision: number;
}

function createKeyStore(bus: Pick<Bus, 'query'>) {
  let now: KeyState = { status: 'loading', keptIn: null, message: null, revision: 0 };
  const [state, setState] = createSignal<KeyState>(now);
  const put = (next: Partial<KeyState>) => {
    now = { ...now, message: null, ...next };
    setState(now);
  };
  const settle = (a: AssetFeedKey) => put({ status: a.is_set ? 'set' : 'none', keptIn: a.kept_in });

  /** The newest question: an answer to an earlier one is dropped. */
  let run = 0;
  let asking: Promise<void> | null = null;
  let user: string | null = null;
  let used = false;

  /** Asks for the status; a key left in this browser goes to the server first. */
  async function read(): Promise<AssetFeedKey> {
    const old = readStored(API_KEY_STORAGE).trim();
    if (old) {
      try {
        const answer = await bus.query('assetfeed.setKey', { api_key: old, if_none: true });
        dropStoredKey();
        return answer;
      } catch (error) {
        // BAD_REQUEST: the saved text was never a key. After any other failure it waits here for the next try.
        if (!(error instanceof ApiError && error.code === 'BAD_REQUEST')) throw error;
        dropStoredKey();
      }
    }
    return bus.query('assetfeed.key', {});
  }

  async function ask(): Promise<void> {
    const mine = ++run;
    try {
      const answer = await read();
      if (mine === run) settle(answer);
    } catch (error) {
      if (mine !== run) return;
      const code = error instanceof ApiError ? error.code : 'INTERNAL';
      if (code === 'NOT_FOUND') put({ status: 'old_server' });
      else if (code === 'UNAUTHORIZED') put({ status: 'signed_out' });
      // A passing failure does not undo what the server said before.
      else if (now.status !== 'set' && now.status !== 'none') put({ status: 'error', message: error instanceof Error ? error.message : null });
    }
  }

  function load(): Promise<void> {
    if (asking) return asking;
    const mine: Promise<void> = ask().finally(() => {
      if (asking === mine) asking = null;
    });
    asking = mine;
    return mine;
  }

  return {
    state,
    /** Asks the server again; what is shown stays until it answers. */
    load,
    /** A widget is on screen: the status is needed. */
    use(): void {
      used = true;
      if (now.status !== 'set' && now.status !== 'none') void load();
    },
    /** The user asked to try again. */
    retry(): void {
      put({ status: 'loading' });
      void load();
    },
    /** Replaces the key on the server. Throws ApiError; the key saved before stays then. */
    async save(key: string): Promise<void> {
      const answer = await bus.query('assetfeed.setKey', { api_key: key });
      dropStoredKey();
      run++;
      put({ revision: now.revision + 1 });
      settle(answer);
    },
    async remove(): Promise<void> {
      const answer = await bus.query('assetfeed.removeKey', {});
      dropStoredKey();
      run++;
      settle(answer);
    },
    /**
     * The page signed in, for the first time or again. The key left in this
     * browser moves now, with or without a widget on screen; a server that
     * keeps keys in memory may have restarted, so a used status is asked again.
     */
    signedIn(userId: string): void {
      if (user !== null && user !== userId) put({ status: 'loading', keptIn: null, revision: now.revision + 1 });
      user = userId;
      if (!used && !readStored(API_KEY_STORAGE)) return;
      asking = null; // A question sent before the sign-in may be refused.
      void load();
    },
  };
}
export type AssetFeedKeyStore = ReturnType<typeof createKeyStore>;

const stores = new WeakMap<object, AssetFeedKeyStore>();

/** The one key store of a page's bus. */
export function assetFeedKeyOf(bus: Pick<Bus, 'query'>): AssetFeedKeyStore {
  let store = stores.get(bus);
  if (!store) {
    store = createKeyStore(bus);
    stores.set(bus, store);
  }
  return store;
}
