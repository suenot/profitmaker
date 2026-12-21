import type { ExchangeAccount } from '@profitmaker/types/contract';

/**
 * Where exchange keys live (#190): a source lists accounts (metadata only) and
 * hands keys to the server process to sign exchange requests. Keys never go
 * back to a page, into a log, an error text or an agent prompt.
 */

export type KeyAccess = 'read' | 'trade';

/** Whose accounts: an SSO identity (cloud) or the owner of a local install (the local page). */
export type KeyOwner = { kind: 'sso'; ssoUserId: string; bearer?: string } | { kind: 'local'; userId: string };

export interface ExchangeKeys {
  apiKey: string;
  secret: string;
  password?: string;
  uid?: string;
}

export interface NewKeyAccount {
  exchange: string;
  label: string | null;
  apiKey: string;
  secret: string;
  password?: string;
  readOnly: boolean;
}

export interface KeySource {
  /** The id prefix of its accounts (`<id>:<account>`); `auth` also takes bare ids. */
  id: string;
  label: string;
  /** Whether this owner's accounts can live here. */
  accepts(owner: KeyOwner): boolean;
  /** Whether new accounts can be added from the terminal. */
  writable(owner: KeyOwner): boolean;
  list(owner: KeyOwner): Promise<ExchangeAccount[]>;
  resolve(owner: KeyOwner, localId: string, want: KeyAccess): Promise<ExchangeKeys>;
  create?(owner: KeyOwner, input: NewKeyAccount): Promise<ExchangeAccount>;
  remove?(owner: KeyOwner, localId: string): Promise<void>;
}

export type KeyErrorCode = 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'BAD_REQUEST' | 'NOT_SUPPORTED' | 'UPSTREAM_UNAVAILABLE';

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

/** How an owner is kept in a stored row (conditional orders): the SSO id as is, a local owner as `local:<userId>`. */
export const ownerKey = (o: KeyOwner): string => (o.kind === 'sso' ? o.ssoUserId : `local:${o.userId}`);
export const ownerFromKey = (key: string): KeyOwner => (key.startsWith('local:') ? { kind: 'local', userId: key.slice(6) } : { kind: 'sso', ssoUserId: key });
