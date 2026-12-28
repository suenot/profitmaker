import type { AccountGrant, ExchangeAccount } from '@profitmaker/types/contract';

/**
 * Where exchange keys live (#190): a source lists accounts (metadata only) and
 * hands keys to the server process to sign exchange requests. Keys never go
 * back to a page, into a log, an error text or an agent prompt.
 */

export type KeyAccess = 'read' | 'trade';

/**
 * Whose accounts: an SSO identity, with the token of the sign-in when there is
 * one, or a standing grant of theirs in its place; or a user of this server: the
 * owner of a local install (its page, or its agent session) or whoever signed
 * in with email and password here.
 */
export type KeyOwner = { kind: 'sso'; ssoUserId: string; bearer?: string; grantId?: string } | { kind: 'local'; userId: string; agent?: true };

export interface ExchangeKeys {
  apiKey: string;
  secret: string;
  password?: string;
  subAccount?: string;
  uid?: string;
}

export interface NewKeyAccount {
  exchange: string;
  label: string | null;
  apiKey: string;
  secret: string;
  password?: string;
  subAccount?: string;
  readOnly: boolean;
}

/** What an edit changes; a field left out stays as it is. */
export interface KeyAccountEdit {
  label?: string | null;
  keys?: { apiKey: string; secret: string };
  /** An empty passphrase removes it. */
  password?: string;
  /** An empty sub-account removes it. */
  subAccount?: string;
  readOnly?: boolean;
  /** The read-only key pair for people the account is shared with; null removes it. */
  readKey?: { apiKey: string; secret: string; password?: string } | null;
}

export interface KeySource {
  /** The id prefix of its accounts (`<id>:<account>`); `auth` also takes bare ids. */
  id: string;
  label: string;
  /** A person confirms each release of its keys: nothing that acts later on its own may count on them (conditional.create). */
  attended?: boolean;
  /** Whether this owner's accounts can live here. */
  accepts(owner: KeyOwner): boolean;
  /** Whether accounts can be added, edited and removed from the terminal. */
  writable(owner: KeyOwner): boolean;
  list(owner: KeyOwner): Promise<ExchangeAccount[]>;
  /** `exchange` is the one the request goes to: a source refuses one that the account is not of (onlyOf in shape.ts), before it opens or asks for the keys. */
  resolve(owner: KeyOwner, localId: string, want: KeyAccess, exchange?: string): Promise<ExchangeKeys>;
  create?(owner: KeyOwner, input: NewKeyAccount): Promise<ExchangeAccount>;
  update?(owner: KeyOwner, localId: string, edit: KeyAccountEdit): Promise<ExchangeAccount>;
  remove?(owner: KeyOwner, localId: string): Promise<void>;
  /** Its keys for trading after the owner's sign-in has ended, for a time the owner chose. Only where it gives none without a sign-in. */
  standing?: {
    /** Asked for on the owner's sign-in; `resolve` takes the id as the owner's `grantId`. */
    grant(owner: KeyOwner, localId: string, forUs: number): Promise<{ id: string; untilUs: number }>;
    revoke(grantId: string): Promise<void>;
  };
  /** Drop what it keeps in memory of this account, so that the next request reads its keys again. */
  forget?(localId: string): void;
  /** Sharing with other users, where the source has other users. */
  sharing?: {
    grants(owner: KeyOwner, localId: string): Promise<AccountGrant[]>;
    share(owner: KeyOwner, localId: string, email: string, access: KeyAccess): Promise<AccountGrant>;
    revoke(owner: KeyOwner, localId: string, grantId: string): Promise<void>;
  };
}

export type KeyErrorCode = 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'BAD_REQUEST' | 'NOT_SUPPORTED' | 'UPSTREAM_UNAVAILABLE';

/** A refusal of a key source; its message never holds key material. */
export class KeyError extends Error {
  constructor(
    readonly code: KeyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'KeyError';
  }
}

/** How an owner is kept in a stored row (conditional orders): the SSO id as is, a user of this server as `local:<userId>`. */
export const ownerKey = (o: KeyOwner): string => (o.kind === 'sso' ? o.ssoUserId : `local:${o.userId}`);
export const ownerFromKey = (key: string): KeyOwner => (key.startsWith('local:') ? { kind: 'local', userId: key.slice(6) } : { kind: 'sso', ssoUserId: key });
