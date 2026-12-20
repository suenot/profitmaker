import { describe, expect, it } from 'vitest';
import { DEFAULT_HOTKEYS } from './hotkeys';
import { createHotkeyHandler } from './hotkeyHandler';

const key = (code: string, extra: Partial<KeyboardEventInit> = {}, target?: EventTarget) => {
  const e = new KeyboardEvent('keydown', { code, key: code.replace(/^Key/, ''), cancelable: true, ...extra });
  if (target) Object.defineProperty(e, 'target', { value: target });
  return e;
};

describe('hotkey handler', () => {
  it('runs the bound action once per press and leaves typing alone', () => {
    const seen: string[] = [];
    const handle = createHotkeyHandler(() => DEFAULT_HOTKEYS, () => ({ buyMarket: () => seen.push('buy'), recenter: () => seen.push('recenter') }));
    const e = key('KeyT');
    expect(handle(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(handle(key('KeyT', { repeat: true }))).toBe(false);
    expect(handle(key('KeyT', {}, document.createElement('input')))).toBe(false);
    const shift = key('ShiftLeft', { shiftKey: true });
    expect(handle(shift)).toBe(true);
    expect(shift.defaultPrevented).toBe(false);
    expect(handle(key('KeyY'))).toBe(false); // bound, but no handler here
    expect(seen).toEqual(['buy', 'recenter']);
  });

  it('keeps the browser from a recenter key other than Shift alone', () => {
    const handle = createHotkeyHandler(() => ({ ...DEFAULT_HOTKEYS, recenter: 'Ctrl+1' }), () => ({ recenter: () => {} }));
    const e = key('Digit1', { ctrlKey: true, key: '1' });
    expect(handle(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
  });
});
