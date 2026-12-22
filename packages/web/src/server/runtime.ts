import type { RuntimeInfo } from '@profitmaker/types/contract';
import { CONTRACT_MAJOR, CONTRACT_VERSION } from '@profitmaker/types/contract/version';
import { request, type ServerTarget } from './http';
import { modeOf, pageMode, rememberMode } from './pageMode';

/**
 * `GET /api/runtime` is the first request of a page: where the server runs,
 * its version and its contract. A server on another contract major cannot
 * talk to this page, so the page asks for a reload (a deploy is under way).
 */

export const CLIENT_CONTRACT = { version: CONTRACT_VERSION, major: CONTRACT_MAJOR } as const;

export async function loadRuntime(target: ServerTarget, signal?: AbortSignal): Promise<RuntimeInfo> {
  const baseUrl = target.baseUrl();
  const info = await request<RuntimeInfo>(target, 'GET', '/api/runtime', undefined, { timeoutMs: 5000, ...(signal ? { signal } : {}) });
  rememberMode(baseUrl, modeOf(info));
  return info;
}

/** A server without sign-in is a local install: the page belongs to its owner, and no MarketMaker user is needed to see the accounts. */
export function needsSignIn(info: { features: Pick<RuntimeInfo['features'], 'sso'> } | null): boolean {
  return info?.features.sso !== false;
}

/** Why the page must be reloaded: the server moved to another contract major, or restarted in the other mode (#201). Null while it need not. */
export function reloadReason(info: Pick<RuntimeInfo, 'contract' | 'demo'>, baseUrl: string): string | null {
  if (info.contract.major !== CONTRACT_MAJOR) return 'The server was updated. Reload the page to keep working.';
  const mode = pageMode(baseUrl);
  if (mode === undefined || mode === modeOf(info)) return null;
  return info.demo
    ? 'The server now runs in demo mode, with paper accounts and invented prices. Reload the page to keep working.'
    : 'The server left demo mode: orders are real now. Reload the page to keep working.';
}
