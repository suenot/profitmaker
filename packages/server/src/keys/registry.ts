import type { AccountGrant, ExchangeAccount } from '@profitmaker/types/contract';
import { authSource } from './authSource';
import { isDemoMode } from '../providers/demoMode';
import { bunSecretStore, createKeychainSource, memorySecretStore, type SecretStore } from './keychainSource';
import { KeyError, type ExchangeKeys, type KeyAccess, type KeyAccountEdit, type KeyOwner, type KeySource, type NewKeyAccount } from './types';

/**
 * The key sources of this server (#190): `auth` (central accounts, SSO) and,
 * in local mode, `keychain` (the OS keychain). An account id names its
 * source: `keychain:<id>`; a bare id is an auth account, as before.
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
const SOURCES: readonly KeySource[] = [authSource, keychainSource];

/** The source an account id belongs to, and its id there. */
export function sourceOf(accountId: string): { source: KeySource; localId: string } {
  const at = accountId.indexOf(':');
  if (at > 0) {
    const prefix = accountId.slice(0, at);
    const source = SOURCES.find((s) => s.id === prefix);
    if (source) return { source, localId: accountId.slice(at + 1) };
  }
  return { source: authSource, localId: accountId };
}

/** One spelling of an account id: `auth:c1` and `c1` are the same auth account (c1). */
export function canonicalAccountId(accountId: string): string {
  const { source, localId } = sourceOf(accountId);
  return source.id === 'auth' ? localId : `${source.id}:${localId}`;
}

/** The keys of one account for its owner. Throws KeyError. */
export async function resolveKeys(owner: KeyOwner, accountId: string, want: KeyAccess): Promise<ExchangeKeys> {
  const { source, localId } = sourceOf(accountId);
  if (!source.accepts(owner)) throw new KeyError('FORBIDDEN', `this sign-in cannot use exchange accounts kept in: ${source.label}`);
  return source.resolve(owner, localId, want);
}

/** Every account of the owner, from each source that takes it (metadata only). */
export async function listAccounts(owner: KeyOwner): Promise<ExchangeAccount[]> {
  const out: ExchangeAccount[] = [];
  for (const s of SOURCES) if (s.accepts(owner)) out.push(...(await s.list(owner)));
  return out;
}

/** The sources this owner has, whether accounts can be added to them here, and shared with others. */
export function keySourcesFor(owner: KeyOwner | null): { id: string; label: string; writable: boolean; shareable?: boolean }[] {
  if (!owner) return [];
  return SOURCES.filter((s) => s.accepts(owner)).map((s) => {
    const writable = s.writable(owner);
    return { id: s.id, label: s.label, writable: writable && !!s.create, ...(writable && s.sharing ? { shareable: true } : {}) };
  });
}

export async function createAccount(owner: KeyOwner, sourceId: string, input: NewKeyAccount): Promise<ExchangeAccount> {
  const source = SOURCES.find((s) => s.id === sourceId);
  if (!source || !source.create || !source.writable(owner)) throw new KeyError('NOT_SUPPORTED', `accounts cannot be added to ${sourceId} here`);
  return source.create(owner, input);
}

/** Change an account of the owner; a new API key always comes with its secret. */
export async function updateAccount(owner: KeyOwner, accountId: string, edit: KeyAccountEdit): Promise<ExchangeAccount> {
  const { source, localId } = sourceOf(accountId);
  if (!source.update || !source.writable(owner)) throw new KeyError('NOT_SUPPORTED', `${source.label} accounts are edited where they were added`);
  if (Object.values(edit).every((v) => v === undefined)) throw new KeyError('BAD_REQUEST', 'nothing to change');
  return source.update(owner, localId, edit);
}

function sharingOf(owner: KeyOwner, accountId: string): { sharing: NonNullable<KeySource['sharing']>; localId: string } {
  const { source, localId } = sourceOf(accountId);
  if (!source.sharing || !source.writable(owner)) throw new KeyError('NOT_SUPPORTED', `accounts of ${source.label} cannot be shared`);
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
  if (!source.remove || !source.writable(owner)) throw new KeyError('NOT_SUPPORTED', `${source.label} accounts are removed where they were added`);
  await source.remove(owner, localId);
}
