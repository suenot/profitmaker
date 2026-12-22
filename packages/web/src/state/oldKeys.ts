import { isRow } from './sanitize';

/**
 * Exchange accounts the first versions of the terminal kept in localStorage,
 * with their keys in clear text (`user-store`). The React client moved them to
 * the auth service at the first sign-in; a browser last used before that still
 * holds them. The page offers to import them into a key source of the server
 * or to delete them (shell/OldKeysNotice.tsx).
 *
 * Only what names an account leaves this module for the page's state. The keys
 * are read for one `accounts.create` at a time and never logged.
 */

const ACCOUNTS_KEY = 'user-store';
/** `encryption-hash` is the AES key of the locked accounts itself, so it goes together with them. */
const OLD_KEYS = [ACCOUNTS_KEY, 'encryption-salt', 'encryption-hash'] as const;

export interface OldAccount {
  /** Its place in the old store; it stays the same while other accounts are removed. */
  ref: string;
  exchange: string;
  label: string | null;
  /** Encrypted with the master password of the old version: it cannot be imported. */
  locked: boolean;
}

export interface OldAccountInput {
  exchange: string;
  label?: string;
  api_key: string;
  secret: string;
  password?: string;
}

type Row = Record<string, unknown>;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const holdsKeys = (row: Row) => text(row.key) !== '' && text(row.privateKey) !== '';

/** The old store and its account rows by place; null when there is none, or nothing in it can be read. */
function open(storage: Storage): { doc: Row; rows: Map<string, Row> } | null {
  const raw = storage.getItem(ACCOUNTS_KEY);
  if (!raw) return null;
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRow(doc)) return null;
  const users = isRow(doc.state) ? doc.state.users : doc.users;
  const rows = new Map<string, Row>();
  if (Array.isArray(users)) {
    users.forEach((user: unknown, u) => {
      if (!isRow(user) || !Array.isArray(user.accounts)) return;
      user.accounts.forEach((account: unknown, a) => {
        if (isRow(account)) rows.set(`${u}.${a}`, account);
      });
    });
  }
  return { doc, rows };
}

/** The accounts whose keys are still in this browser. */
export function readOldAccounts(storage: Storage): OldAccount[] {
  const found = open(storage);
  if (!found) return [];
  return [...found.rows].flatMap(([ref, row]) =>
    holdsKeys(row) ? [{ ref, exchange: text(row.exchange).toLowerCase(), label: text(row.email) || text(row.notes) || null, locked: row.isEncrypted === true }] : [],
  );
}

/** Deletes the old accounts, their keys and what the old encryption left. */
export function deleteOldKeys(storage: Storage): void {
  for (const key of OLD_KEYS) storage.removeItem(key);
}

/** At the start: deletes the old store when no account in it has keys. Answers whether some do. */
export function tidyOldKeys(storage: Storage): boolean {
  if (readOldAccounts(storage).length > 0) return true;
  deleteOldKeys(storage);
  return false;
}

/** Takes the keys of one account out of the old store; the last one takes the store with it. */
function forget(storage: Storage, ref: string): void {
  const found = open(storage);
  const row = found?.rows.get(ref);
  if (!found || !row) return;
  for (const field of ['key', 'privateKey', 'password', 'uid']) delete row[field];
  storage.setItem(ACCOUNTS_KEY, JSON.stringify(found.doc));
  tidyOldKeys(storage);
}

/**
 * Imports the accounts one by one. The keys of an account leave the browser's
 * storage only after `create` has succeeded for it. One that failed stays, and
 * its reason is in the answer; a refused sign-in ends the import and is thrown.
 */
export async function importOldAccounts(o: {
  storage: Storage;
  create: (input: OldAccountInput) => Promise<unknown>;
  /** False once the page belongs to somebody else: the rest is not sent. */
  current: () => boolean;
}): Promise<{ imported: number; failed: Map<string, string> }> {
  const failed = new Map<string, string>();
  let imported = 0;
  for (const { ref, exchange, label, locked } of readOldAccounts(o.storage)) {
    if (locked) continue;
    if (!o.current()) break;
    // Read again: another tab may have deleted it since.
    const row = open(o.storage)?.rows.get(ref);
    if (!row || !holdsKeys(row)) continue;
    const password = text(row.password);
    try {
      await o.create({
        exchange,
        ...(label ? { label: label.slice(0, 64) } : {}),
        api_key: text(row.key),
        secret: text(row.privateKey),
        ...(password ? { password } : {}),
      });
    } catch (err) {
      if ((err as { code?: unknown }).code === 'UNAUTHORIZED') throw err;
      failed.set(ref, err instanceof Error ? err.message : String(err));
      continue;
    }
    forget(o.storage, ref);
    imported += 1;
  }
  return { imported, failed };
}
