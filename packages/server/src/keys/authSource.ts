import type { ExchangeAccount } from '@profitmaker/types/contract';
import { AuthAccountsError, fetchCredentials, proxyMeExchanges } from '../services/authAccounts';
import { KeyError, type KeyAccess, type KeyOwner, type KeySource } from './types';

/** One row of auth's /api/v1/me/exchanges as a contract account (metadata only); null without an id or exchange. */
export function toExchangeAccount(v: unknown): ExchangeAccount | null {
  const r = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const id = typeof r.id === 'string' && r.id ? r.id : null;
  const exchange = typeof r.exchange === 'string' && r.exchange ? r.exchange : null;
  if (!id || !exchange) return null;
  return {
    id,
    exchange,
    label: typeof r.label === 'string' && r.label.trim() ? r.label : null,
    read_only: r.read_only === true,
    access_level: r.access_level === 'read' || r.access_level === 'trade' ? r.access_level : null,
    shared: r.shared === true,
  };
}

const codeOf = (status: number) => (status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : 'UPSTREAM_UNAVAILABLE');

/**
 * auth.marketmaker.cc: central accounts of an SSO identity. The keys come
 * server-to-server and are cached for 60 s (services/authAccounts.ts);
 * accounts are added and shared in auth, not here.
 */
export const authSource: KeySource = {
  id: 'auth',
  label: 'MarketMaker account',
  accepts: (owner) => owner.kind === 'sso',
  writable: () => false,
  async list(owner) {
    if (owner.kind !== 'sso' || !owner.bearer) return [];
    const { status, body } = await proxyMeExchanges({ bearer: owner.bearer, method: 'GET' });
    if (status === 401 || status === 403) throw new KeyError('UNAUTHORIZED', 'The accounts service did not accept the sign-in.');
    if (status >= 400) throw new KeyError('UPSTREAM_UNAVAILABLE', `The accounts service answered ${status}.`);
    const rows = Array.isArray(body) ? body : body && typeof body === 'object' && Array.isArray((body as { accounts?: unknown }).accounts) ? (body as { accounts: unknown[] }).accounts : [];
    return rows.flatMap((row) => toExchangeAccount(row) ?? []);
  },
  async resolve(owner: KeyOwner, localId: string, want: KeyAccess) {
    if (owner.kind !== 'sso') throw new KeyError('FORBIDDEN', 'MarketMaker accounts need an SSO sign-in');
    try {
      const c = await fetchCredentials({ ssoUserId: owner.ssoUserId, credentialId: localId, want });
      return { apiKey: c.apiKey, secret: c.secret, ...(c.password ? { password: c.password } : {}) };
    } catch (error) {
      if (error instanceof AuthAccountsError) throw new KeyError(codeOf(error.status), error.message);
      throw new KeyError('UPSTREAM_UNAVAILABLE', 'failed to resolve account credentials');
    }
  },
};
