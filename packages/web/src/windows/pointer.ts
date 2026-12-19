import type { Point } from '@profitmaker/wm-core';

export interface PointerLoop {
  /** The latest pointer position, at most once per animation frame. */
  frame: (p: Point) => void;
  /** The gesture is over: the button went up, or the pointer was cancelled or lost. `moved` is false when the pointer never moved. */
  end: (p: Point, moved: boolean) => void;
}

export interface FrameClock {
  request: (fn: () => void) => number;
  cancel: (handle: number) => void;
}

const browserClock: FrameClock = {
  request: (fn) => requestAnimationFrame(fn),
  cancel: (h) => cancelAnimationFrame(h),
};

/**
 * Follows one pointer from its pointerdown until it goes up.
 *
 * - Moves are read on the window, so they arrive wherever the pointer is.
 * - The pointer is captured by `el` on its first move, not on pointerdown:
 *   capture moves the click to `el`, so a press that does not move still
 *   clicks the button or double-clicks the title it started on.
 * - `frame` runs at most once per animation frame with the latest position,
 *   so a burst of moves costs one style write.
 *
 * Returns a function that stops following without calling `end`.
 */
export function trackPointer(down: PointerEvent, el: HTMLElement, loop: PointerLoop, clock: FrameClock = browserClock): () => void {
  const id = down.pointerId;
  const start = { x: down.clientX, y: down.clientY };
  let last = start;
  let moved = false;
  let pending: number | null = null;
  let done = false;
  let captured = false;

  const run = () => {
    pending = null;
    loop.frame(last);
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    last = { x: e.clientX, y: e.clientY };
    if (!moved && last.x === start.x && last.y === start.y) return;
    moved = true;
    if (!captured) {
      captured = true;
      try {
        el.setPointerCapture(id);
      } catch {
        // No active pointer with this id (synthetic events): the window still hears the moves.
      }
    }
    if (pending === null) pending = clock.request(run);
  };
  const stop = () => {
    done = true;
    if (pending !== null) clock.cancel(pending);
    pending = null;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onLost);
    el.removeEventListener('lostpointercapture', onLost);
    try {
      if (captured && el.hasPointerCapture(id)) el.releasePointerCapture(id);
    } catch {
      // Already released.
    }
  };
  const finish = (p: Point) => {
    if (done) return;
    stop();
    loop.end(p, moved);
  };
  function onUp(e: PointerEvent) {
    if (e.pointerId !== id) return;
    const p = { x: e.clientX, y: e.clientY };
    if (p.x !== start.x || p.y !== start.y) moved = true;
    finish(p);
  }
  function onLost(e: PointerEvent) {
    if (e.pointerId === id) finish(last);
  }

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onLost);
  el.addEventListener('lostpointercapture', onLost);
  return () => {
    if (!done) stop();
  };
}
