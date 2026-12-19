import { afterEach, describe, expect, it } from 'vitest';
import { trackPointer, type FrameClock } from './pointer';

/** A frame clock the test steps by hand. */
function manualClock() {
  const queue = new Map<number, () => void>();
  let next = 1;
  const clock: FrameClock = {
    request: (fn) => {
      queue.set(next, fn);
      return next++;
    },
    cancel: (h) => void queue.delete(h),
  };
  return {
    clock,
    pending: () => queue.size,
    frame: () => {
      const fns = [...queue.values()];
      queue.clear();
      for (const fn of fns) fn();
    },
  };
}

const pointer = (type: string, x: number, y: number, id = 1) => {
  const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }) as MouseEvent & { pointerId: number };
  Object.defineProperty(e, 'pointerId', { value: id });
  return e as unknown as PointerEvent;
};

let el: HTMLElement;
afterEach(() => el?.remove());

function setup() {
  el = document.createElement('div');
  document.body.append(el);
  const captured: number[] = [];
  el.setPointerCapture = (id: number) => void captured.push(id);
  el.hasPointerCapture = (id: number) => captured.includes(id);
  el.releasePointerCapture = () => undefined;
  return captured;
}

describe('trackPointer', () => {
  it('reports at most one position per frame, the latest one', () => {
    setup();
    const c = manualClock();
    const frames: Array<[number, number]> = [];
    trackPointer(pointer('pointerdown', 10, 10), el, { frame: (p) => frames.push([p.x, p.y]), end: () => undefined }, c.clock);
    for (let i = 1; i <= 5; i++) window.dispatchEvent(pointer('pointermove', 10 + i, 10 + i));
    expect(c.pending()).toBe(1);
    c.frame();
    expect(frames).toEqual([[15, 15]]);
  });

  it('captures the pointer on the first move, not on press', () => {
    const captured = setup();
    trackPointer(pointer('pointerdown', 10, 10), el, { frame: () => undefined, end: () => undefined }, manualClock().clock);
    expect(captured).toEqual([]);
    window.dispatchEvent(pointer('pointermove', 10, 10));
    expect(captured).toEqual([]);
    window.dispatchEvent(pointer('pointermove', 12, 10));
    expect(captured).toEqual([1]);
  });

  it('ends on pointerup with the last position and whether the pointer moved', () => {
    setup();
    const c = manualClock();
    const ends: Array<[number, number, boolean]> = [];
    trackPointer(pointer('pointerdown', 10, 10), el, { frame: () => undefined, end: (p, moved) => ends.push([p.x, p.y, moved]) }, c.clock);
    window.dispatchEvent(pointer('pointermove', 40, 30));
    window.dispatchEvent(pointer('pointerup', 40, 30));
    expect(ends).toEqual([[40, 30, true]]);
    // The frame that was pending is dropped; nothing more arrives after the end.
    expect(c.pending()).toBe(0);
    window.dispatchEvent(pointer('pointermove', 50, 50));
    window.dispatchEvent(pointer('pointerup', 50, 50));
    expect(ends).toHaveLength(1);
  });

  it('reports a press without a move as not moved', () => {
    setup();
    const ends: boolean[] = [];
    trackPointer(pointer('pointerdown', 10, 10), el, { frame: () => undefined, end: (_p, moved) => ends.push(moved) }, manualClock().clock);
    window.dispatchEvent(pointer('pointerup', 10, 10));
    expect(ends).toEqual([false]);
  });

  it('ignores other pointers and stops without an end when asked', () => {
    setup();
    const c = manualClock();
    const seen: string[] = [];
    const stop = trackPointer(pointer('pointerdown', 10, 10, 1), el, { frame: () => seen.push('frame'), end: () => seen.push('end') }, c.clock);
    window.dispatchEvent(pointer('pointermove', 30, 30, 2));
    expect(c.pending()).toBe(0);
    window.dispatchEvent(pointer('pointermove', 30, 30, 1));
    stop();
    c.frame();
    window.dispatchEvent(pointer('pointerup', 30, 30, 1));
    expect(seen).toEqual([]);
  });
});
