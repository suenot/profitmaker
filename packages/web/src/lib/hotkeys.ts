/**
 * Trading hotkeys (#47): actions, their default keys, and matching of keyboard
 * events to bindings. A binding is a combo string such as "T", "Space",
 * "Shift", "Ctrl+K" or "Alt+Shift+1". Keys are read from KeyboardEvent.code,
 * the physical key, so a binding works in any keyboard layout (T is T on a
 * Russian layout too).
 */

export type HotkeyAction =
  | 'buyMarket'
  | 'sellMarket'
  | 'closePosition'
  | 'cancelAll'
  | 'emergencyFlatten'
  | 'toggleFollow'
  | 'recenter';

/** label names the action in settings; hint is its word in the ladder's key strip. */
export const HOTKEY_ACTIONS: ReadonlyArray<{ id: HotkeyAction; label: string; hint?: string }> = [
  { id: 'buyMarket', label: 'Buy at market', hint: 'buy' },
  { id: 'sellMarket', label: 'Sell at market', hint: 'sell' },
  { id: 'closePosition', label: 'Flatten the position', hint: 'close' },
  { id: 'cancelAll', label: 'Cancel all orders', hint: 'cancel' },
  { id: 'emergencyFlatten', label: 'Cancel all and flatten', hint: 'flatten' },
  { id: 'toggleFollow', label: 'Follow mode', hint: 'follow' },
  { id: 'recenter', label: 'Snap to price' },
];

export type HotkeyBindings = Record<HotkeyAction, string | null>;

export const DEFAULT_HOTKEYS: Readonly<HotkeyBindings> = {
  buyMarket: 'T',
  sellMarket: 'Y',
  closePosition: 'D',
  cancelAll: 'Space',
  emergencyFlatten: 'Escape',
  toggleFollow: 'R',
  recenter: 'Shift',
};

export interface KeyLike {
  code?: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

const MODIFIER_CODES = /^(Control|Alt|Meta|OS)(Left|Right)?$/;
const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Meta', 'OS', 'AltGraph']);

const baseFromCode = (code: string): string | null => {
  if (MODIFIER_CODES.test(code)) return null;
  if (/^Shift(Left|Right)?$/.test(code)) return 'Shift';
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1] ?? null;
  m = /^Digit(\d)$/.exec(code);
  if (m) return m[1] ?? null;
  m = /^Numpad(\d)$/.exec(code);
  if (m) return `Num${m[1]}`;
  m = /^Arrow(Up|Down|Left|Right)$/.exec(code);
  if (m) return m[1] ?? null;
  return code;
};

const baseFromKey = (key: string): string | null => {
  if (MODIFIER_KEYS.has(key)) return null;
  if (key === ' ' || key === 'Spacebar') return 'Space';
  if (key === 'Esc') return 'Escape';
  if (key.length === 1) return key.toUpperCase();
  return key.replace(/^Arrow/, '');
};

/** The combo string of a key event, or null for a lone Ctrl, Alt or Meta. */
export const comboFromEvent = (e: KeyLike): string | null => {
  const base = e.code ? baseFromCode(e.code) : baseFromKey(e.key);
  if (!base) return null;
  if (base === 'Shift') return e.ctrlKey || e.altKey || e.metaKey ? null : 'Shift';
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.metaKey && 'Meta', e.shiftKey && 'Shift'].filter(Boolean);
  return [...mods, base].join('+');
};

/**
 * What a key the terminal keeps for itself does, null for a free one: such a
 * key cannot be a trading hotkey. The digits 1 to 5 toggle the Scalper panes.
 * (React used Ctrl or Cmd with a digit, which browsers keep for switching
 * tabs.)
 */
export const reservedUse = (combo: string): string | null => (/^[1-5]$/.test(combo) ? 'toggles Scalper panes' : combo === 'Ctrl+Backquote' ? 'opens the agent column' : null);

export const isReservedCombo = (combo: string): boolean => reservedUse(combo) !== null;

export const resolveHotkey = (e: KeyLike, bindings: Readonly<HotkeyBindings>): HotkeyAction | null => {
  const combo = comboFromEvent(e);
  if (!combo) return null;
  for (const { id } of HOTKEY_ACTIONS) if (bindings[id] === combo) return id;
  return null;
};

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/** A combo as shown to people: "Ctrl+K", "⌘K" on a Mac, "—" when unbound. */
export const hotkeyLabel = (combo: string | null | undefined): string => {
  if (!combo) return '—';
  if (!isMac()) return combo;
  return combo.replace(/Meta\+/g, '⌘').replace(/Ctrl\+/g, '⌃').replace(/Alt\+/g, '⌥').replace(/Shift\+/g, '⇧');
};

/** The key strip, as in "T buy · Y sell · Space cancel"; unbound actions are left out. */
export const hotkeyHint = (bindings: Readonly<HotkeyBindings>): string =>
  HOTKEY_ACTIONS.filter((a) => a.hint && bindings[a.id])
    .map((a) => `${hotkeyLabel(bindings[a.id])} ${a.hint}`)
    .join(' · ');

/** "Buy at market (T)", or the label alone when the action has no key. */
export const withHotkey = (label: string, combo: string | null | undefined): string =>
  combo ? `${label} (${hotkeyLabel(combo)})` : label;
