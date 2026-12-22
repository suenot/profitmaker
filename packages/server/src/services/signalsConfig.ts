import type { RuntimeMode } from '@profitmaker/types/contract';
import { isDemoMode } from '../providers/demoMode';

/**
 * Where trading signals come from (#314):
 *
 *   CONTROL_PANEL_URL  base address of the control panel, https (http on this machine only)
 *
 * This server holds no key of its own: it asks as the signed-in user, with
 * their sign-in token, and the control panel decides who may see the signals.
 * So the address must be one that may be shown that token. Apart from the
 * reader (signals.ts), so GET /api/runtime can check it without loading the
 * providers.
 */
type Env = Record<string, string | undefined>;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
let warned: string | null = null;

/** The control panel of this server, or null. An address that cannot be used is reported once and counts as none. */
export function controlPanel(env: Env = process.env): string | null {
  const raw = env.CONTROL_PANEL_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) throw new Error('not https');
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    // The value may carry a password in its address: name the setting, not what it holds.
    if (warned !== raw) console.warn('[signals] CONTROL_PANEL_URL is not an https address: signals are off');
    warned = raw;
    return null;
  }
}

/** A local terminal has no sign-in to ask with, so it has signals in demo mode only. */
export function hasSignals(mode: RuntimeMode, env: Env = process.env): boolean {
  return isDemoMode(env) || (mode !== 'local' && controlPanel(env) !== null);
}
