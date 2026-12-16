import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_HOTKEYS, resolveHotkey, type HotkeyAction, type HotkeyBindings } from '../lib/hotkeys';

/**
 * The viewer's trading hotkeys (#47), shared by the Scalper and DOM Ladder
 * widgets and kept in this browser. A key belongs to one action: binding it to
 * another action takes it from the first.
 */
interface HotkeysState {
  bindings: HotkeyBindings;
  /** Binds combo to action (null unbinds); returns the action that lost the key, if any. */
  setBinding: (action: HotkeyAction, combo: string | null) => HotkeyAction | null;
  reset: () => void;
}

export const useHotkeysStore = create<HotkeysState>()(
  persist(
    (set, get) => ({
      bindings: { ...DEFAULT_HOTKEYS },
      setBinding: (action, combo) => {
        const current = get().bindings;
        let displaced: HotkeyAction | null = null;
        const next: HotkeyBindings = { ...current, [action]: combo };
        if (combo) {
          for (const id of Object.keys(next) as HotkeyAction[]) {
            if (id !== action && next[id] === combo) {
              next[id] = null;
              displaced = id;
            }
          }
        }
        set({ bindings: next });
        return displaced;
      },
      reset: () => set({ bindings: { ...DEFAULT_HOTKEYS } }),
    }),
    {
      name: 'profitmaker-hotkeys',
      version: 1,
      partialize: (state) => ({ bindings: state.bindings }),
      // Actions added after a save get their default key, unless it is taken.
      merge: (persisted, current) => {
        const saved = (persisted as Partial<HotkeysState> | undefined)?.bindings ?? {};
        const bindings = { ...current.bindings };
        const used = new Set(Object.values(saved).filter(Boolean));
        for (const id of Object.keys(bindings) as HotkeyAction[]) {
          if (id in saved) bindings[id] = (saved as HotkeyBindings)[id] ?? null;
          else if (bindings[id] && used.has(bindings[id])) bindings[id] = null;
        }
        return { ...current, bindings };
      },
    },
  ),
);

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

/**
 * A keydown handler that runs the handler of the action bound to the pressed
 * key. Ignores typing in inputs and auto-repeat (a held key is one order).
 * Returns true when it handled the event.
 */
export const useHotkeyHandler = (
  handlers: Partial<Record<HotkeyAction, () => void>>,
): ((e: React.KeyboardEvent) => boolean) => {
  const bindings = useHotkeysStore((s) => s.bindings);
  // The handlers object is new on every render; a ref keeps the callback stable.
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  return useCallback(
    (e: React.KeyboardEvent) => {
      if (isTyping(e.target) || e.repeat) return false;
      const action = resolveHotkey(e, bindings);
      const run = action ? handlersRef.current[action] : undefined;
      if (!run) return false;
      // Shift alone keeps its default, so Shift+click still selects text.
      if (action !== 'recenter') e.preventDefault();
      run();
      return true;
    },
    [bindings],
  );
};
