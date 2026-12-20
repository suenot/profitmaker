import { comboFromEvent, resolveHotkey, type HotkeyAction, type HotkeyBindings } from './hotkeys';

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

/**
 * A keydown handler that runs the action bound to the pressed key (the DOM
 * Ladder and Scalper hotkeys). Typing in a field and auto-repeat are ignored:
 * a held key is one order. Returns true when it handled the event.
 */
export function createHotkeyHandler(bindings: () => Readonly<HotkeyBindings>, handlers: () => Partial<Record<HotkeyAction, () => void>>) {
  return (e: KeyboardEvent): boolean => {
    if (isTyping(e.target) || e.repeat) return false;
    const action = resolveHotkey(e, bindings());
    const run = action ? handlers()[action] : undefined;
    if (!run) return false;
    // Shift alone keeps its default, so Shift+click still selects text; any
    // other key, recenter on Ctrl+1 too, is kept from the browser.
    if (comboFromEvent(e) !== 'Shift') e.preventDefault();
    run();
    return true;
  };
}
