import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { THEMES } from 'virtual:pm-themes';
import { applyAppearance, DEFAULT_APPEARANCE, normalizeAppearance, systemPrefersDark, type Appearance } from '../appearance/appearance';
import type { CatalogTheme } from '../appearance/catalog';
import type { Prefs } from '../state/prefs';

export const TERMINAL_THEMES: readonly CatalogTheme[] = THEMES;

/** The theme for the script in index.html, which runs before IndexedDB can be read: without it the page flashes white. */
function rememberLook(a: Appearance): void {
  try {
    localStorage.setItem('pm-look', JSON.stringify({ mode: a.mode, dark: a.darkTheme, light: a.lightTheme }));
  } catch {
    // no localStorage: the next page starts in the default theme
  }
}

/**
 * The viewer's appearance from prefs, applied to <html> whenever it or the
 * system color scheme changes. Create once, in the app root.
 */
export function createAppearance(prefs: Prefs) {
  const [prefersDark, setPrefersDark] = createSignal(systemPrefersDark());
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setPrefersDark(mq.matches);
    mq.addEventListener('change', onChange);
    onCleanup(() => mq.removeEventListener('change', onChange));
  } catch {
    // no matchMedia (tests)
  }
  const appearance = createMemo(() => normalizeAppearance(prefs.state.appearance as Partial<Record<keyof Appearance, unknown>> | null, TERMINAL_THEMES));
  const active = createMemo(() => {
    const a = appearance();
    const mode = a.mode === 'system' ? (prefersDark() ? 'dark' : 'light') : a.mode;
    return { id: mode === 'dark' ? a.darkTheme : a.lightTheme, mode } as const;
  });
  createEffect(
    () => ({ a: appearance(), dark: prefersDark() }),
    ({ a, dark }) => {
      applyAppearance(a, dark);
      rememberLook(a);
    },
  );
  return {
    appearance,
    /** The catalog theme and mode on screen. */
    active,
    update(patch: Partial<Appearance>) {
      prefs.set('appearance', { ...appearance(), ...patch });
    },
    reset() {
      prefs.set('appearance', { ...DEFAULT_APPEARANCE });
    },
  };
}

export type AppearanceState = ReturnType<typeof createAppearance>;
