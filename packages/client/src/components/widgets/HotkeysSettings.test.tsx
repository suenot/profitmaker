// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_HOTKEYS } from '../../lib/hotkeys';
import { useHotkeysStore } from '../../store/hotkeysStore';
import HotkeysSettings from './HotkeysSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('HotkeysSettings (#47)', () => {
  let hostEl: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    useHotkeysStore.getState().reset();
    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    root = createRoot(hostEl);
    act(() => root.render(<HotkeysSettings />));
  });

  afterEach(() => {
    act(() => root.unmount());
    hostEl.remove();
  });

  const button = (label: string) => hostEl.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const key = (type: 'keydown' | 'keyup', code: string, k: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent(type, { code, key: k, bubbles: true, cancelable: true, ...init });
    act(() => {
      document.body.dispatchEvent(e);
    });
    return e;
  };
  const bindings = () => useHotkeysStore.getState().bindings;

  it('binds the next key pressed, before anything else on the page sees it', () => {
    const outside = vi.fn();
    document.addEventListener('keydown', outside, true);
    expect(button('Key for Buy at market').textContent).toBe('T');

    act(() => button('Key for Buy at market').click());
    expect(button('Key for Buy at market').textContent).toBe('Press a key…');
    key('keydown', 'ControlLeft', 'Control', { ctrlKey: true }); // waits for the key itself
    key('keydown', 'KeyB', 'b', { ctrlKey: true });
    document.removeEventListener('keydown', outside, true);

    expect(outside).not.toHaveBeenCalled();
    expect(bindings().buyMarket).toBe('Ctrl+B');
    expect(button('Key for Buy at market').textContent).toBe('Ctrl+B');
  });

  it('moves a taken key and says which action lost it', () => {
    act(() => button('Key for Sell at market').click());
    key('keydown', 'KeyT', 't');
    expect(bindings()).toMatchObject({ sellMarket: 'T', buyMarket: null });
    expect(hostEl.querySelector('[role="status"]')?.textContent).toContain('"Buy at market"');
    expect(button('Key for Buy at market').textContent).toBe('—');
  });

  it('binds Shift alone on release, and Shift+key when a key follows', () => {
    act(() => button('Key for Follow mode').click());
    key('keydown', 'ShiftLeft', 'Shift', { shiftKey: true });
    key('keydown', 'KeyF', 'F', { shiftKey: true });
    expect(bindings().toggleFollow).toBe('Shift+F');

    act(() => button('Key for Cancel all orders').click());
    key('keydown', 'ShiftLeft', 'Shift', { shiftKey: true });
    key('keyup', 'ShiftLeft', 'Shift');
    expect(bindings()).toMatchObject({ cancelAll: 'Shift', recenter: null });
  });

  it('refuses Ctrl+digit, removes a key and resets all keys', () => {
    act(() => button('Key for Flatten the position').click());
    key('keydown', 'Digit2', '2', { ctrlKey: true });
    expect(bindings().closePosition).toBe('D');
    expect(hostEl.querySelector('[role="status"]')?.textContent).toContain('Scalper panes');
    key('keydown', 'Escape', 'Escape');
    expect(bindings()).toMatchObject({ closePosition: 'Escape', emergencyFlatten: null });

    act(() => button('Remove key for Cancel all orders').click());
    expect(bindings().cancelAll).toBeNull();
    act(() => [...hostEl.querySelectorAll('button')].find((b) => b.textContent === 'Reset keys')!.click());
    expect(bindings()).toEqual(DEFAULT_HOTKEYS);
  });
});
