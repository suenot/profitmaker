import type { ServerMode } from '@profitmaker/types/server-mode';

/**
 * The mode (demo or live) each server ran in when this page first read it
 * (#201). It never changes while the page is open: every request carries it,
 * so after a restart in the other mode the server refuses this page's orders
 * until it is reloaded, instead of taking a paper order for a real one.
 */
const loaded = new Map<string, ServerMode>();

const keyOf = (baseUrl: string): string => baseUrl.replace(/\/+$/, '');

export const modeOf = (info: { demo: boolean }): ServerMode => (info.demo ? 'demo' : 'live');

/** Keeps the first mode read from a server; a later one is ignored. */
export function rememberMode(baseUrl: string, mode: ServerMode): void {
  if (!loaded.has(keyOf(baseUrl))) loaded.set(keyOf(baseUrl), mode);
}

/** The mode this page loaded in, or undefined before the first answer. */
export const pageMode = (baseUrl: string): ServerMode | undefined => loaded.get(keyOf(baseUrl));

export const clearPageModesForTests = (): void => loaded.clear();
