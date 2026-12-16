import { describe, expect, it } from 'vitest';
import { DEFAULT_HOTKEYS, comboFromEvent, hotkeyHint, isReservedCombo, resolveHotkey, withHotkey, type KeyLike } from './hotkeys';

const ev = (code: string, key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  code, key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods,
});

describe('hotkeys (#47)', () => {
  it('names a key by its physical position, so a Russian layout still hits T', () => {
    expect(comboFromEvent(ev('KeyT', 't'))).toBe('T');
    expect(comboFromEvent(ev('KeyT', 'е'))).toBe('T');
    expect(comboFromEvent(ev('Space', ' '))).toBe('Space');
    expect(comboFromEvent(ev('Escape', 'Escape'))).toBe('Escape');
    expect(comboFromEvent(ev('Digit1', '1', { ctrlKey: true }))).toBe('Ctrl+1');
    expect(comboFromEvent(ev('KeyK', 'K', { shiftKey: true, altKey: true }))).toBe('Alt+Shift+K');
    expect(comboFromEvent(ev('ArrowUp', 'ArrowUp'))).toBe('Up');
    expect(comboFromEvent(ev('Numpad5', '5'))).toBe('Num5');
  });

  it('treats Shift alone as a key and a lone Ctrl, Alt or Meta as nothing yet', () => {
    expect(comboFromEvent(ev('ShiftLeft', 'Shift', { shiftKey: true }))).toBe('Shift');
    expect(comboFromEvent(ev('ControlLeft', 'Control', { ctrlKey: true }))).toBeNull();
    expect(comboFromEvent(ev('AltRight', 'Alt', { altKey: true }))).toBeNull();
    expect(comboFromEvent(ev('MetaLeft', 'Meta', { metaKey: true }))).toBeNull();
  });

  it('falls back to the key when the event has no code', () => {
    expect(comboFromEvent({ ...ev('', ' '), code: undefined })).toBe('Space');
    expect(comboFromEvent({ ...ev('', 'y'), code: undefined })).toBe('Y');
  });

  it('resolves the defaults to the keys the widgets always had', () => {
    expect(resolveHotkey(ev('KeyT', 't'), DEFAULT_HOTKEYS)).toBe('buyMarket');
    expect(resolveHotkey(ev('KeyY', 'y'), DEFAULT_HOTKEYS)).toBe('sellMarket');
    expect(resolveHotkey(ev('KeyD', 'd'), DEFAULT_HOTKEYS)).toBe('closePosition');
    expect(resolveHotkey(ev('KeyR', 'r'), DEFAULT_HOTKEYS)).toBe('toggleFollow');
    expect(resolveHotkey(ev('Space', ' '), DEFAULT_HOTKEYS)).toBe('cancelAll');
    expect(resolveHotkey(ev('Escape', 'Escape'), DEFAULT_HOTKEYS)).toBe('emergencyFlatten');
    expect(resolveHotkey(ev('ShiftLeft', 'Shift', { shiftKey: true }), DEFAULT_HOTKEYS)).toBe('recenter');
    // A modifier makes it another key: Ctrl+T is not T.
    expect(resolveHotkey(ev('KeyT', 't', { ctrlKey: true }), DEFAULT_HOTKEYS)).toBeNull();
    expect(resolveHotkey(ev('KeyB', 'b'), DEFAULT_HOTKEYS)).toBeNull();
  });

  it('follows a rebinding and ignores an unbound action', () => {
    const bindings = { ...DEFAULT_HOTKEYS, buyMarket: 'Ctrl+B', sellMarket: null };
    expect(resolveHotkey(ev('KeyB', 'b', { ctrlKey: true }), bindings)).toBe('buyMarket');
    expect(resolveHotkey(ev('KeyT', 't'), bindings)).toBeNull();
    expect(resolveHotkey(ev('KeyY', 'y'), bindings)).toBeNull();
  });

  it('reserves Ctrl or Cmd with a digit for the Scalper panes and labels tooltips', () => {
    expect(isReservedCombo('Ctrl+3')).toBe(true);
    expect(isReservedCombo('Meta+1')).toBe(true);
    expect(isReservedCombo('Alt+1')).toBe(false);
    expect(withHotkey('Buy at market', 'T')).toBe('Buy at market (T)');
    expect(withHotkey('Buy at market', null)).toBe('Buy at market');
    expect(hotkeyHint(DEFAULT_HOTKEYS)).toBe('T buy · Y sell · D close · Space cancel · Escape flatten · R follow');
    expect(hotkeyHint({ ...DEFAULT_HOTKEYS, buyMarket: 'B', sellMarket: null })).toMatch(/^B buy · D close/);
  });
});
