import type { AccountGrant, ExchangeAccount, ExchangeAccounts } from '@profitmaker/types/contract';
import type { Repositories } from '../db/repositories';
import { authSource } from './authSource';
import { isDemoMode } from '../providers/demoMode';
import { createKeyAudit, type KeyAudit } from './audit';
import { createDbSource } from './dbSource';
import { bindEnvAccounts, createEnvSource, readEnvAccounts, type EnvAccountOwner } from './envSource';
import { findKeybook, openKeybook, type Keybook } from './keybookClient';
import { createKeybookSource } from './keybookSource';
import { bunSecretStore, createKeychainSource, memorySecretStore, type SecretStore } from './keychainSource';
import { masterKeys, type MasterKeys } from './masterKeys';
import { canonicalExchangeId } from '../services/exchangeIds';
import { needsPassphrase, needsSubAccount, unsupportedCredentials } from './passphrase';
import { KeyError, type ExchangeKeys, type KeyAccess, type KeyAccountEdit, type KeyOwner, type KeySource, type NewKeyAccount } from './types';

/**
 * The key sources of this server (docs/key-sources.md):
 *
 *   auth      MarketMaker accounts, for an SSO sign-in
 *   keychain  the OS keychain of a local install
 *   keybook   the owner's KeyBook vault, on a local install: a person confirms each release
 *   env       accounts the operator set on the server, read only
 *   db        this server's own database, sealed with KEYS_MASTER_KEY
 *
 * An account id names its source: `db:<id>`; a bare id is an auth account.
 * KEY_SOURCES picks which of them are used, and in what order; unset, all that
 * are configured. Every use of keys passes resolveKeys, which writes the audit.
 */

let keychainStore: SecretStore | null | undefined;
/** The keychain of a local install (in demo mode a store in memory instead); null elsewhere (a cloud server keeps no keys). */
export function localKeychainStore(): SecretStore | null {
  if (keychainStore === undefined) {
    const local = (process.env.PROFITMAKER_MODE ?? '').trim().toLowerCase() === 'local';
    keychainStore = !local ? null : isDemoMode() ? memorySecretStore() : bunSecretStore('cc.marketmaker.profitmaker');
  }
  return keychainStore;
}

/** Tests: a fake keychain (or none). */
export function setKeychainStoreForTests(store: SecretStore | null | undefined): void {
  keychainStore = store;
  keychainSource.clearCache();
}

export const keychainSource = createKeychainSource(() => localKeychainStore());

// Until startKeySources gives them something to serve, keybook, env and db accept nobody:
// their prefixes are known all the same, so no such id is taken for an auth account.
const unconfigured = () => Promise.reject(new KeyError('NOT_SUPPORTED', 'this server keeps no exchange accounts in its database'));
const noDatabase = createDbSource(
  { list: unconfigured, get: unconfigured, insert: unconfigured, update: unconfigured, delete: unconfigured, sealedWithOther: unconfigured },
  () => null,
  unconfigured,
);
const closed = () => Promise.reject(new Error('KeyBook is not used here'));
const noKeybook = createKeybookSource({ keybook: { find: closed, secret: closed }, folder: 'profitmaker', userId: '', needsPassphrase, needsSubAccount });
const UNSTARTED: readonly KeySource[] = [authSource, keychainSource, noKeybook, createEnvSource([]), noDatabase];

/** Every source this server knows, and the ones it uses, in their order. */
let known = UNSTARTED;
let enabled = UNSTARTED;
let audit: KeyAudit = createKeyAudit();

export interface KeySourceDeps {
  repos: Pick<Repositories, 'credentials' | 'users'>;
  /** The owner of a local install; null on a shared server. */
  installOwner(): Promise<EnvAccountOwner | null>;
  audit?: KeyAudit;
  /** KeyBook on this computer; null when it is not installed. */
  keybook?: (env: Record<string, string | undefined>) => Keybook | null;
}

const installedKeybook = (env: Record<string, string | undefined>): Keybook | null => {
  const bin = findKeybook(env);
  return bin ? openKeybook(bin, { env }) : null;
};

/**
 * Read the settings of the key sources, once, before the server listens.
 * Throws on anything wrong: a source named in KEY_SOURCES that cannot work here
 * must not go unnoticed.
 */
export async function startKeySources(env: Record<string, string | undefined>, deps: KeySourceDeps): Promise<void> {
  const masters: MasterKeys | null = masterKeys(env);
  const wanted = (env.KEY_SOURCES ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  const uses = (id: string) => wanted.length === 0 || wanted.includes(id);

  const specs = uses('env') ? readEnvAccounts(env) : [];
  const accounts = await bindEnvAccounts(specs, {
    installOwner: deps.installOwner,
    byEmail: async (email) => {
      const user = await deps.repos.users.findByEmail(email);
      return user ? { userId: user.id, ssoUserId: user.ssoUserId } : null;
    },
  });
  const vault = uses('keybook') ? await keybookSettings(env, deps) : null;
  if (typeof vault === 'string' && env.KEYBOOK_FOLDER?.trim() && !isDemoMode()) throw new Error(`KEYBOOK_FOLDER: keybook ${vault}`);
  const all: readonly KeySource[] = [
    authSource,
    keychainSource,
    vault && typeof vault === 'object' ? createKeybookSource({ ...vault, needsPassphrase, needsSubAccount }) : noKeybook,
    createEnvSource(accounts),
    createDbSource(
      deps.repos.credentials,
      () => masters,
      async (ssoUserId) => (await deps.repos.users.findBySsoUserId(ssoUserId))?.id ?? null,
    ),
  ];

  const missing: Record<string, string | null> = {
    auth: null,
    keychain: localKeychainStore() ? null : 'needs a local install (PROFITMAKER_MODE=local) on a system with a keychain',
    keybook: typeof vault === 'string' ? vault : null,
    env: accounts.length ? null : 'needs accounts in EXCHANGE_ACCOUNTS_FILE or EXCHANGE__<LABEL>__* variables',
    db: masters ? null : 'needs KEYS_MASTER_KEY (openssl rand -hex 32)',
  };
  const use = [...new Set(wanted)].map((id) => {
    const source = all.find((s) => s.id === id);
    if (!source) throw new Error(`KEY_SOURCES: there is no key source "${id}"; this server knows ${all.map((s) => s.id).join(', ')}`);
    if (missing[id]) throw new Error(`KEY_SOURCES: ${id} ${missing[id]}`);
    return source;
  });
  known = all;
  enabled = use.length ? use : all;
  audit = deps.audit ?? createKeyAudit();
}

/** What the KeyBook source needs, or the words for what is missing. */
async function keybookSettings(env: Record<string, string | undefined>, deps: KeySourceDeps): Promise<{ keybook: Keybook; folder: string; userId: string } | string> {
  const owner = await deps.installOwner();
  if (!owner) return 'needs a local install (PROFITMAKER_MODE=local)';
  if (isDemoMode()) return 'is not used in demo mode';
  const folder = (env.KEYBOOK_FOLDER ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!folder) return 'needs KEYBOOK_FOLDER, the folder in KeyBook that holds your exchange accounts';
  const keybook = (deps.keybook ?? installedKeybook)(env);
  if (!keybook) return 'needs the KeyBook app; if it is installed, set KEYBOOK_BIN to the full path of its keybook program';
  return { keybook, folder, userId: owner.userId };
}

/** Tests: back to the sources of a server with no settings, or to these ones. */
export function setKeySourcesForTests(sources?: readonly KeySource[], log?: KeyAudit): void {
  known = enabled = sources ?? UNSTARTED;
  audit = log ?? createKeyAudit();
}

/** Whether this owner has the source here. */
const takes = (source: KeySource, owner: KeyOwner): boolean => enabled.includes(source) && source.accepts(owner);
const writes = (source: KeySource, owner: KeyOwner): boolean => enabled.includes(source) && source.writable(owner);

/** The source an account id belongs to, and its id there. */
export function sourceOf(accountId: string): { source: KeySource; localId: string } {
  const at = accountId.indexOf(':');
  if (at > 0) {
    const prefix = accountId.slice(0, at);
    const source = known.find((s) => s.id === prefix);
    if (source) return { source, localId: accountId.slice(at + 1) };
  }
  return { source: authSource, localId: accountId };
}

/** One spelling of an account id: `auth:c1` and `c1` are the same auth account (c1). */
export function canonicalAccountId(accountId: string): string {
  const { source, localId } = sourceOf(accountId);
  return source.id === 'auth' ? localId : `${source.id}:${localId}`;
}

/** Whether the keys of this account can only be had with its owner's SSO sign-in. */
export const needsSsoSignIn = (accountId: string): boolean => sourceOf(accountId).source.id === 'auth';

/**
 * The keys of this account for trading later, with no sign-in of its owner, for
 * `forUs` from now (the source may cut that). Asked for on the owner's sign-in;
 * leaves a line in the audit. Null where the source has no such thing.
 */
export async function grantStanding(owner: KeyOwner, accountId: string, forUs: number): Promise<{ id: string; untilUs: number } | null> {
  const { source, localId } = sourceOf(accountId);
  if (!source.standing) return null;
  const id = canonicalAccountId(accountId);
  try {
    const grant = await source.standing.grant(owner, localId, forUs);
    audit(owner, source.id, id, 'trade', undefined, 'keys.grant');
    return grant;
  } catch (error) {
    audit(owner, source.id, id, 'trade', error instanceof KeyError ? error.code : 'UPSTREAM_UNAVAILABLE', 'keys.grant');
    throw error;
  }
}

/** Ends what grantStanding gave for this account. */
export async function revokeStanding(accountId: string, grantId: string): Promise<void> {
  await sourceOf(accountId).source.standing?.revoke(grantId);
}

/** Whether a person confirms each use of this account's keys, so that nothing may count on them later. */
export const isAttended = (accountId: string): boolean => sourceOf(accountId).source.attended === true;

/** The keys of one account for its owner, for a request to this exchange. Throws KeyError. The only way to them: each use leaves a line in the audit. */
export async function resolveKeys(owner: KeyOwner, accountId: string, want: KeyAccess, exchange: string): Promise<ExchangeKeys> {
  const { source, localId } = sourceOf(accountId);
  const id = canonicalAccountId(accountId);
  try {
    if (!takes(source, owner)) throw new KeyError('FORBIDDEN', `this sign-in cannot use exchange accounts kept in: ${source.label}`);
    const keys = await source.resolve(owner, localId, want, exchange);
    audit(owner, source.id, id, want);
    return keys;
  } catch (error) {
    audit(owner, source.id, id, want, error instanceof KeyError ? error.code : 'UPSTREAM_UNAVAILABLE');
    throw error;
  }
}

/** The exchange refused the keys of this account: read them again next time, they may have been changed. */
export function forgetKeys(accountId: string): void {
  const { source, localId } = sourceOf(accountId);
  source.forget?.(localId);
}

/**
 * Every account of the owner, from each source that takes it (metadata only).
 * A source that waits for a person may be locked: it is named in `unavailable`
 * and does not take the accounts of the others with it.
 */
export async function listAccounts(owner: KeyOwner): Promise<ExchangeAccounts> {
  const accounts: ExchangeAccount[] = [];
  const unavailable: NonNullable<ExchangeAccounts['unavailable']> = [];
  for (const s of enabled) {
    if (!s.accepts(owner)) continue;
    try {
      const own = await s.list(owner);
      accounts.push(...(s.attended ? own.map((a) => ({ ...a, attended: true })) : own));
    } catch (error) {
      if (!s.attended || !(error instanceof KeyError)) throw error;
      unavailable.push({ source: s.id, label: s.label, message: error.message });
    }
  }
  return { accounts, ...(unavailable.length ? { unavailable } : {}) };
}

/** The sources this owner has, whether accounts can be added to them here, and shared with others. */
export function keySourcesFor(owner: KeyOwner | null): { id: string; label: string; writable: boolean; shareable?: boolean }[] {
  if (!owner) return [];
  return enabled.filter((s) => s.accepts(owner)).map((s) => {
    const writable = s.writable(owner);
    return { id: s.id, label: s.label, writable: writable && !!s.create, ...(writable && s.sharing ? { shareable: true } : {}) };
  });
}

export async function createAccount(owner: KeyOwner, sourceId: string, input: NewKeyAccount): Promise<ExchangeAccount> {
  const source = enabled.find((s) => s.id === sourceId);
  if (!source || !source.create || !source.writable(owner)) throw new KeyError('NOT_SUPPORTED', `accounts cannot be added to ${sourceId} here`);
  const missing = unsupportedCredentials(input.exchange);
  if (missing.length) {
    const id = canonicalExchangeId(input.exchange.trim().toLowerCase());
    throw new KeyError('NOT_SUPPORTED', `${id} accounts are not supported yet (requires ${missing.join(', ')}).`);
  }
  return source.create(owner, input);
}

/** Change an account of the owner; a new API key always comes with its secret. */
export async function updateAccount(owner: KeyOwner, accountId: string, edit: KeyAccountEdit): Promise<ExchangeAccount> {
  const { source, localId } = sourceOf(accountId);
  if (!source.update || !writes(source, owner)) throw new KeyError('NOT_SUPPORTED', `${source.label} accounts are edited where they were added`);
  if (Object.values(edit).every((v) => v === undefined)) throw new KeyError('BAD_REQUEST', 'nothing to change');
  return source.update(owner, localId, edit);
}

function sharingOf(owner: KeyOwner, accountId: string): { sharing: NonNullable<KeySource['sharing']>; localId: string } {
  const { source, localId } = sourceOf(accountId);
  if (!source.sharing || !writes(source, owner)) throw new KeyError('NOT_SUPPORTED', `accounts of ${source.label} cannot be shared`);
  return { sharing: source.sharing, localId };
}

export async function accountGrants(owner: KeyOwner, accountId: string): Promise<AccountGrant[]> {
  const { sharing, localId } = sharingOf(owner, accountId);
  return sharing.grants(owner, localId);
}

export async function shareAccount(owner: KeyOwner, accountId: string, email: string, access: KeyAccess): Promise<AccountGrant> {
  const { sharing, localId } = sharingOf(owner, accountId);
  return sharing.share(owner, localId, email, access);
}

export async function revokeAccount(owner: KeyOwner, accountId: string, grantId: string): Promise<void> {
  const { sharing, localId } = sharingOf(owner, accountId);
  await sharing.revoke(owner, localId, grantId);
}

export async function removeAccount(owner: KeyOwner, accountId: string): Promise<void> {
  const { source, localId } = sourceOf(accountId);
  if (!source.remove || !writes(source, owner)) throw new KeyError('NOT_SUPPORTED', `${source.label} accounts are removed where they were added`);
  await source.remove(owner, localId);
}
