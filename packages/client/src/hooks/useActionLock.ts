import { useRef } from 'react';

/**
 * Lets one trading action run at a time.
 *
 * A `busy` state flag is not enough: it changes only after React re-renders,
 * so a held hotkey (keyboard auto-repeat) or a fast double click can start a
 * second market order before the buttons disable. The lock flips at once.
 */
export interface ActionLock {
  /** Takes the lock. Returns false when another action already holds it. */
  tryAcquire(): boolean;
  release(): void;
  readonly held: boolean;
}

export function createActionLock(): ActionLock {
  let held = false;
  return {
    tryAcquire() {
      if (held) return false;
      held = true;
      return true;
    },
    release() {
      held = false;
    },
    get held() {
      return held;
    },
  };
}

/** One lock per component instance, stable across renders. */
export function useActionLock(): ActionLock {
  const ref = useRef<ActionLock | null>(null);
  if (!ref.current) ref.current = createActionLock();
  return ref.current;
}
