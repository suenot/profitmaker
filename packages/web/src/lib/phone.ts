import { createSignal, onCleanup } from 'solid-js';

/** Below Tailwind's md breakpoint the desktop window manager has no room: one widget fills the screen. */
export const PHONE_QUERY = '(max-width: 767px)';

export function createPhone(): () => boolean {
  const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(PHONE_QUERY) : null;
  const [phone, setPhone] = createSignal(query?.matches === true);
  if (query) {
    const onChange = (e: MediaQueryListEvent) => setPhone(e.matches);
    query.addEventListener?.('change', onChange);
    onCleanup(() => query.removeEventListener?.('change', onChange));
  }
  return phone;
}
