import { usFromIso, type AccountGrant, type ExchangeAccount } from '@profitmaker/types/contract';
import { AuthAccountsError, fetchCredentials, invalidateCredentialCache, proxyMeExchanges, requestStandingGrant, revokeStandingGrant, safeWords, type ResolvedCredentials } from '../services/authAccounts';
import { isSandboxKey } from '../services/sandbox';
import { onlyOf } from './shape';
import { KeyError, type KeyAccess, type KeyErrorCode, type KeyOwner, type KeySource } from './types';

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const level = (v: unknown): KeyAccess | null => (v === 'read' || v === 'trade' ? v : null);
const createdAt = (v: unknown) => {
  const us = typeof v === 'string' ? usFromIso(v) : null;
  return us === null ? {} : { created_ts_us: us };
};

/** One row of auth's /api/v1/me/exchanges as a contract account (metadata only); null without an id or exchange. */
export function toExchangeAccount(v: unknown): ExchangeAccount | null {
  const r = record(v);
  const id = text(r.id);
  const exchange = text(r.exchange);
  if (!id || !exchange) return null;
  const suffix = text(r.api_key_suffix);
  return {
    id,
    exchange,
    label: text(r.label),
    read_only: r.read_only === true,
    access_level: level(r.access_level),
    shared: r.shared === true,
    ...(suffix ? { key_suffix: suffix.slice(-8) } : {}),
    ...(typeof r.has_ro_keys === 'boolean' ? { has_read_key: r.has_ro_keys } : {}),
    ...(typeof r.has_sub_account === 'boolean' ? { has_sub_account: r.has_sub_account } : {}),
    ...(r.sandbox === true ? { sandbox: true } : {}),
    ...createdAt(r.created_at),
  };
}

const codeOf = (status: number): KeyErrorCode =>
  status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : status === 400 || status === 422 ? 'BAD_REQUEST' : 'UPSTREAM_UNAVAILABLE';

const keyError = (error: unknown, otherwise: string) => (error instanceof AuthAccountsError ? new KeyError(codeOf(error.status), error.message) : new KeyError('UPSTREAM_UNAVAILABLE', otherwise));

interface Call {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Path segments after /me/exchanges. */
  path?: string[];
  body?: Record<string, unknown>;
  /** What was submitted and must never come back in an error text. */
  secrets?: (string | undefined)[];
  /** What a status means for the user, where auth's own words would not help. */
  say?: Partial<Record<number, string>>;
}

/** One call to auth on the user's own sign-in. Throws KeyError on a refusal. */
async function callAuth(owner: KeyOwner, call: Call): Promise<unknown> {
  if (owner.kind !== 'sso' || !owner.bearer) throw new KeyError('UNAUTHORIZED', 'MarketMaker accounts need an SSO sign-in');
  // An id that the address would lose or read as a step up names nothing.
  if (call.path?.some((p) => ['', '.', '..'].includes(p))) throw new KeyError('NOT_FOUND', call.say?.[404] ?? NOT_OWN);
  const { status, body } = await proxyMeExchanges({
    bearer: owner.bearer,
    method: call.method,
    subPath: (call.path ?? []).map((p) => `/${encodeURIComponent(p)}`).join(''),
    ...(call.body ? { body: call.body } : {}),
  });
  if (status < 400) return body;
  const code = codeOf(status);
  if (code === 'UNAUTHORIZED') throw new KeyError(code, 'The accounts service did not accept the sign-in. Sign in again.');
  if (code === 'UPSTREAM_UNAVAILABLE') throw new KeyError(code, `The accounts service answered ${status}. Try again in a minute.`);
  const safe = safeWords(record(body).error, call.secrets) || 'The accounts service refused the change.';
  throw new KeyError(code, call.say?.[status] ?? safe);
}

const NAME_TAKEN = 'You already have an account with this name on this exchange. Give it another name.';
const NOT_OWN = 'No such account among your own ones.';

/**
 * Accounts whose owner added no separate read-only key: auth gives nobody else
 * their only key for reading, even to a person who may trade with it. For such
 * a person the server reads with the trading key; this remembers which
 * accounts need it, so each read does not start with a refusal.
 */
const readsWithTradeKey = new Map<string, number>();
const READS_WITH_TRADE_MS = 60_000;

type SsoOwner = Extract<KeyOwner, { kind: 'sso' }>;
const refused = (error: unknown) => error instanceof AuthAccountsError && error.status === 403;

const keysOf = (owner: SsoOwner, credentialId: string, want: KeyAccess): Promise<ResolvedCredentials> =>
  fetchCredentials({ ssoUserId: owner.ssoUserId, credentialId, want, ...(owner.bearer ? { userToken: owner.bearer } : {}), ...(owner.grantId ? { grantId: owner.grantId } : {}) });

async function keysForReading(owner: SsoOwner, credentialId: string): Promise<ResolvedCredentials> {
  const key = `${owner.ssoUserId}|${credentialId}`;
  const now = Date.now();
  for (const [k, until] of readsWithTradeKey) if (until <= now) readsWithTradeKey.delete(k);
  if (readsWithTradeKey.has(key)) {
    try {
      return await keysOf(owner, credentialId, 'trade');
    } catch (error) {
      if (!refused(error)) throw error; // A bad sign-in or a busy service: another call would end the same.
      readsWithTradeKey.delete(key); // The access changed: ask for reading again.
    }
  }
  try {
    return await keysOf(owner, credentialId, 'read');
  } catch (error) {
    if (!refused(error)) throw error;
    // Without trade access this is refused as well, and the first refusal says why.
    const keys = await keysOf(owner, credentialId, 'trade').catch(() => null);
    if (!keys) throw error;
    readsWithTradeKey.set(key, now + READS_WITH_TRADE_MS);
    return keys;
  }
}

/**
 * auth.marketmaker.cc: central accounts of an SSO identity. The keys come
 * server-to-server with the user's own token as proof, or a standing grant made
 * on it, and are cached for 60 s (services/authAccounts.ts); accounts are added, edited and shared there on the user's own sign-in.
 */
export const authSource: KeySource = {
  id: 'auth',
  label: 'MarketMaker account',
  accepts: (owner) => owner.kind === 'sso',
  writable: (owner) => owner.kind === 'sso' && !!owner.bearer,
  async list(owner) {
    if (owner.kind !== 'sso' || !owner.bearer) return [];
    const { status, body } = await proxyMeExchanges({ bearer: owner.bearer, method: 'GET' });
    if (status === 401 || status === 403) throw new KeyError('UNAUTHORIZED', 'The accounts service did not accept the sign-in.');
    if (status >= 400) throw new KeyError('UPSTREAM_UNAVAILABLE', `The accounts service answered ${status}.`);
    const accounts = record(body).accounts;
    const rows = Array.isArray(body) ? body : Array.isArray(accounts) ? accounts : [];
    return rows.flatMap((row) => toExchangeAccount(row) ?? []);
  },
  async resolve(owner: KeyOwner, localId: string, want: KeyAccess, exchange?: string) {
    if (owner.kind !== 'sso') throw new KeyError('FORBIDDEN', 'MarketMaker accounts need an SSO sign-in');
    const c = await (want === 'read' ? keysForReading(owner, localId) : keysOf(owner, localId, want)).catch((error: unknown) => {
      throw keyError(error, 'failed to resolve account credentials');
    });
    // The service names the exchange together with the keys, so this is the first moment to compare.
    onlyOf(c.exchange, exchange);
    return {
      apiKey: c.apiKey,
      secret: c.secret,
      ...(c.password ? { password: c.password } : {}),
      ...(c.subAccount ? { subAccount: c.subAccount } : {}),
    };
  },
  standing: {
    async grant(owner, localId, forUs) {
      if (owner.kind !== 'sso') throw new KeyError('FORBIDDEN', 'MarketMaker accounts need an SSO sign-in');
      try {
        return await requestStandingGrant({ ssoUserId: owner.ssoUserId, credentialId: localId, userToken: owner.bearer, forUs });
      } catch (error) {
        throw keyError(error, 'The key service gave no permission to use this account without a sign-in.');
      }
    },
    revoke: revokeStandingGrant,
  },
  async create(owner, input) {
    const row = await callAuth(owner, {
      method: 'POST',
      body: {
        exchange: input.exchange.trim().toLowerCase(),
        ...(input.label?.trim() ? { label: input.label.trim() } : {}),
        api_key: input.apiKey.trim(),
        api_secret: input.secret.trim(),
        ...(input.password?.trim() ? { passphrase: input.password.trim() } : {}),
        ...(input.subAccount?.trim() ? { sub_account: input.subAccount.trim() } : {}),
        read_only: input.readOnly,
      },
      secrets: [input.apiKey.trim(), input.secret.trim(), input.password?.trim(), input.subAccount?.trim()],
      say: { 409: NAME_TAKEN },
    });
    return ownAccount(row, !!input.subAccount?.trim(), isSandboxKey(input.apiKey.trim()));
  },
  async update(owner, localId, edit) {
    const readKey = edit.readKey === null ? { apiKey: '', secret: '', password: '' } : edit.readKey;
    const row = await callAuth(owner, {
      method: 'PATCH',
      path: [localId],
      body: {
        ...(edit.label === undefined ? {} : { label: edit.label?.trim() ?? '' }),
        ...(edit.keys ? { api_key: edit.keys.apiKey.trim(), api_secret: edit.keys.secret.trim() } : {}),
        ...(edit.password === undefined ? {} : { passphrase: edit.password.trim() }),
        ...(edit.subAccount === undefined ? {} : { sub_account: edit.subAccount.trim() }),
        ...(edit.readOnly === undefined ? {} : { read_only: edit.readOnly }),
        ...(readKey ? { api_key_ro: readKey.apiKey.trim(), api_secret_ro: readKey.secret.trim(), passphrase_ro: readKey.password?.trim() ?? '' } : {}),
      },
      secrets: [edit.keys?.apiKey.trim(), edit.keys?.secret.trim(), edit.password?.trim(), edit.subAccount?.trim(), readKey?.apiKey.trim(), readKey?.secret.trim(), readKey?.password?.trim()],
      say: { 404: NOT_OWN, 409: NAME_TAKEN },
    });
    invalidateCredentialCache(localId);
    return ownAccount(
      row,
      edit.subAccount === undefined ? undefined : !!edit.subAccount.trim(),
      edit.keys ? isSandboxKey(edit.keys.apiKey.trim()) : undefined,
    );
  },
  async remove(owner, localId) {
    await callAuth(owner, { method: 'DELETE', path: [localId], say: { 404: NOT_OWN } });
    invalidateCredentialCache(localId);
  },
  forget: invalidateCredentialCache,
  sharing: {
    async grants(owner, localId) {
      const rows = await callAuth(owner, { method: 'GET', path: [localId, 'grants'], say: { 403: NOT_OWN, 404: NOT_OWN } });
      return (Array.isArray(rows) ? rows : []).flatMap((v): AccountGrant[] => {
        const r = record(v);
        const id = text(r.id);
        const access = level(r.access_level);
        return id && access ? [{ id, email: text(r.grantee_email), access_level: access, ...createdAt(r.created_at) }] : [];
      });
    },
    async share(owner, localId, email, access) {
      const to = email.trim();
      const row = record(
        await callAuth(owner, {
          method: 'POST',
          path: [localId, 'grants'],
          body: { grantee_email: to, access_level: access },
          say: { 403: NOT_OWN, 404: 'No MarketMaker user signs in with this email.' },
        }),
      );
      // The person's keys here follow the new access at once, not after the cache runs out.
      invalidateCredentialCache(localId);
      const id = text(row.id);
      if (!id) throw new KeyError('UPSTREAM_UNAVAILABLE', 'The accounts service gave no id of the access. Open the account again to see who has it.');
      return { id, email: to, access_level: level(row.access_level) ?? access };
    },
    async revoke(owner, localId, grantId) {
      await callAuth(owner, { method: 'DELETE', path: [localId, 'grants', grantId], say: { 403: NOT_OWN, 404: 'This person no longer has access.' } });
      invalidateCredentialCache(localId);
    },
  },
};

/**
 * The row auth answers a write with: always the caller's own account, though it does not say so.
 * It names a sub-account or sandbox key in the list alone, so `named` and `sandbox` are what the write itself tells about them.
 */
function ownAccount(row: unknown, named: boolean | undefined, sandbox: boolean | undefined): ExchangeAccount {
  const account = toExchangeAccount({
    access_level: 'trade',
    has_sub_account: named,
    ...record(row),
    ...(sandbox === undefined ? {} : { sandbox }),
    shared: false,
  });
  if (!account) throw new KeyError('UPSTREAM_UNAVAILABLE', 'The accounts service kept the change but did not describe the account. Reload the list.');
  return account;
}
