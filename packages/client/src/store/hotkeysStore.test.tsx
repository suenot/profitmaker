// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_HOTKEYS } from '../lib/hotkeys';
import { useHotkeyHandler, useHotkeysStore } from './hotkeysStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('hotkeys store (#47)', () => {
  beforeEach(() => {
    localStorage.clear();
    useHotkeysStore.getState().reset();
  });

  it('gives a key to one action only and resets to the defaults', () => {
    const { setBinding } = useHotkeysStore.getState();
    expect(setBinding('buyMarket', 'B')).toBeNull();
    // Y belongs to "sell"; taking it for "buy" leaves "sell" without a key.
    expect(setBinding('buyMarket', 'Y')).toBe('sellMarket');
    expect(useHotkeysStore.getState().bindings).toMatchObject({ buyMarket: 'Y', sellMarket: null });
    useHotkeysStore.getState().reset();
    expect(useHotkeysStore.getState().bindings).toEqual(DEFAULT_HOTKEYS);
  });

  it('saves to this browser and keeps a default only where it is still free', async () => {
    useHotkeysStore.getState().setBinding('cancelAll', 'X');
    expect(JSON.parse(localStorage.getItem('profitmaker-hotkeys') ?? '{}').state.bindings.cancelAll).toBe('X');

    // A save from before "recenter" existed, whose user already put Shift on "buy".
    const old = { ...DEFAULT_HOTKEYS, buyMarket: 'Shift' } as Record<string, string | null>;
    delete old.recenter;
    localStorage.setItem('profitmaker-hotkeys', JSON.stringify({ state: { bindings: old }, version: 1 }));
    await useHotkeysStore.persist.rehydrate();
    const b = useHotkeysStore.getState().bindings;
    expect(b.buyMarket).toBe('Shift');
    expect(b.recenter).toBeNull();
    expect(b.sellMarket).toBe('Y');
  });
});

describe('useHotkeyHandler (#47)', () => {
  let hostEl: HTMLDivElement;
  let root: Root;
  const buy = vi.fn();
  const cancel = vi.fn();

  const Probe: React.FC = () => {
    const onKeyDown = useHotkeyHandler({ buyMarket: buy, cancelAll: cancel });
    return (
      <div tabIndex={0} data-testid="pad" onKeyDown={onKeyDown}>
        <input aria-label="qty" />
      </div>
    );
  };

  beforeEach(() => {
    localStorage.clear();
    useHotkeysStore.getState().reset();
    buy.mockClear();
    cancel.mockClear();
    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    root = createRoot(hostEl);
    act(() => root.render(<Probe />));
  });

  afterEach(() => {
    act(() => root.unmount());
    hostEl.remove();
  });

  const press = (target: Element, code: string, key: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true, ...init });
    act(() => {
      target.dispatchEvent(e);
    });
    return e;
  };

  it('runs the action bound to the key, and a rebound key moves with it', () => {
    const pad = hostEl.querySelector('[data-testid="pad"]')!;
    const space = press(pad, 'Space', ' ');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(space.defaultPrevented).toBe(true);
    press(pad, 'KeyT', 't');
    expect(buy).toHaveBeenCalledTimes(1);

    act(() => {
      useHotkeysStore.getState().setBinding('buyMarket', 'B');
    });
    press(pad, 'KeyT', 't');
    expect(buy).toHaveBeenCalledTimes(1);
    press(pad, 'KeyB', 'b');
    expect(buy).toHaveBeenCalledTimes(2);
  });

  it('ignores auto-repeat and typing in an input', () => {
    const pad = hostEl.querySelector('[data-testid="pad"]')!;
    press(pad, 'KeyT', 't', { repeat: true });
    press(hostEl.querySelector('input')!, 'KeyT', 't');
    expect(buy).not.toHaveBeenCalled();
  });
});
