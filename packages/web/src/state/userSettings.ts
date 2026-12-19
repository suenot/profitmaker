import type { DocHost } from '../persist/host';
import { isRow } from './sanitize';

/**
 * A copy of the user's server-side settings (`settings.*` commands), so
 * choices such as the Module Store off-lists are known at start, before the
 * server answers (parity fix 1). The copy belongs to one user: another
 * identity in this browser does not read it.
 */
export interface UserSettingsDoc {
  /** User id the copy belongs to; null before the first sign-in. */
  owner: string | null;
  /**
   * The local identity that signed in as owner (an SSO session id, or
   * "token" for the API token). Known before the server answers, so the copy
   * can be used on the first render when the identity is the same.
   */
  identity: string | null;
  values: Record<string, unknown>;
}

export const USER_SETTINGS_VERSION = 1;
export const BUILTIN_WIDGETS_OFF = 'builtinWidgets.disabled';
export const MODULES_OFF = 'modules.disabled';

export function loadUserSettings(data: unknown, version: number): UserSettingsDoc | undefined {
  if (version !== USER_SETTINGS_VERSION || !isRow(data)) return undefined;
  return {
    owner: typeof data.owner === 'string' ? data.owner : null,
    identity: typeof data.identity === 'string' ? data.identity : null,
    values: isRow(data.values) ? data.values : {},
  };
}

const stringList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export type UserSettings = ReturnType<typeof createUserSettings>;

export function createUserSettings(host: DocHost) {
  const doc = host.define<UserSettingsDoc>({
    name: 'user-settings',
    version: USER_SETTINGS_VERSION,
    initial: () => ({ owner: null, identity: null, values: {} }),
    load: loadUserSettings,
  });
  const state = doc.state;
  /** The value for this user, undefined when the copy is someone else's or has no such key. */
  const get = (owner: string | null, key: string): unknown => (owner !== null && state.owner === owner ? state.values[key] : undefined);
  return {
    doc,
    state,
    get,
    /** Built-in widget types the user switched off. */
    builtinOff: (owner: string | null) => stringList(get(owner, BUILTIN_WIDGETS_OFF)),
    /** Module ids the user hid. */
    modulesOff: (owner: string | null) => stringList(get(owner, MODULES_OFF)),
    /** The server's full list for this user replaces the copy. */
    setAll(owner: string, values: Record<string, unknown>, identity: string | null = null) {
      doc.replace({ owner, identity, values: { ...values } });
    },
    /**
     * The owner to read the copy as before the stream names the user: the
     * saved owner when this browser still has the identity that saved it.
     */
    ownerAtStart: (identity: string | null): string | null => (identity !== null && state.identity === identity ? state.owner : null),
    /** One key changed (here or on the server). */
    set(owner: string, key: string, value: unknown) {
      doc.update((d) => {
        if (d.owner !== owner) {
          d.owner = owner;
          d.identity = null;
          d.values = {};
        }
        if (value === null || value === undefined) delete d.values[key];
        else d.values[key] = value;
      });
    },
  };
}
