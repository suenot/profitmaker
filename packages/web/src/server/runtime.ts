import type { RuntimeInfo } from '@profitmaker/types/contract';
import { CONTRACT_MAJOR, CONTRACT_VERSION } from '@profitmaker/types/contract/version';
import { request, type ServerTarget } from './http';

/**
 * `GET /api/runtime` is the first request of a page: where the server runs,
 * its version and its contract. A server on another contract major cannot
 * talk to this page, so the page asks for a reload (a deploy is under way).
 */

export const CLIENT_CONTRACT = { version: CONTRACT_VERSION, major: CONTRACT_MAJOR } as const;

export function loadRuntime(target: ServerTarget, signal?: AbortSignal): Promise<RuntimeInfo> {
  return request<RuntimeInfo>(target, 'GET', '/api/runtime', undefined, { timeoutMs: 5000, ...(signal ? { signal } : {}) });
}

/** A server without sign-in is a local install: the page belongs to its owner, and no MarketMaker user is needed to see the accounts. */
export function needsSignIn(info: { features: Pick<RuntimeInfo['features'], 'sso'> } | null): boolean {
  return info?.features.sso !== false;
}

export function needsReload(info: Pick<RuntimeInfo, 'contract'>): boolean {
  return info.contract.major !== CONTRACT_MAJOR;
}
