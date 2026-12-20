import type { DocHost } from '../persist/host';
import { DEFAULT_HOTKEYS, HOTKEY_ACTIONS, isReservedCombo, type HotkeyAction, type HotkeyBindings } from '../lib/hotkeys';
import { isRow } from './sanitize';

/** Trading hotkeys of the Scalper and DOM Ladder (#47), kept in this browser. */
export interface HotkeysDoc {
  bindings: HotkeyBindings;
}

export const HOTKEYS_VERSION = 1;

/**
 * Saved bindings over the defaults. An action added after the save gets its
 * default key, unless the saved bindings already use that key. A saved key
 * that is reserved now (the digits of the Scalper panes) is dropped: the
 * action shows no key in the editor and can be bound again.
 */
export function mergeBindings(saved: unknown): HotkeyBindings {
  const row = isRow(saved) ? saved : {};
  const bindings: HotkeyBindings = { ...DEFAULT_HOTKEYS };
  const used = new Set(Object.values(row).filter((v): v is string => typeof v === 'string' && v !== ''));
  for (const { id } of HOTKEY_ACTIONS) {
    if (id in row) {
      const v = row[id];
      bindings[id] = typeof v === 'string' && v !== '' && !isReservedCombo(v) ? v : null;
    } else if (bindings[id] && used.has(bindings[id]!)) {
      bindings[id] = null;
    }
  }
  return bindings;
}

export function loadHotkeys(data: unknown, version: number): HotkeysDoc | undefined {
  if (version !== HOTKEYS_VERSION || !isRow(data)) return undefined;
  return { bindings: mergeBindings(data.bindings) };
}

export type Hotkeys = ReturnType<typeof createHotkeys>;

export function createHotkeys(host: DocHost) {
  const doc = host.define<HotkeysDoc>({
    name: 'hotkeys',
    version: HOTKEYS_VERSION,
    initial: () => ({ bindings: { ...DEFAULT_HOTKEYS } }),
    load: loadHotkeys,
  });
  return {
    doc,
    state: doc.state,
    /** Binds combo to action (null unbinds); returns the action that lost the key, if any. */
    setBinding(action: HotkeyAction, combo: string | null): HotkeyAction | null {
      let displaced: HotkeyAction | null = null;
      doc.update((d) => {
        if (combo) {
          for (const { id } of HOTKEY_ACTIONS) {
            if (id !== action && d.bindings[id] === combo) {
              d.bindings[id] = null;
              displaced = id;
            }
          }
        }
        d.bindings[action] = combo;
      });
      return displaced;
    },
    reset() {
      doc.reset();
    },
  };
}
