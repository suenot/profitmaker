import { readFileSync, statSync } from 'node:fs';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import { isSandboxKey } from '../services/sandbox';
import { exchangeId, keyPair, labelOf, onlyOf } from './shape';
import { KeyError, type ExchangeKeys, type KeyOwner, type KeySource } from './types';

/**
 * Exchange accounts the operator set on the server itself (headless bots, CI):
 *
 *   EXCHANGE_ACCOUNTS_FILE=/path/accounts.json   {"accounts": [{...}]}, mode 600
 *   EXCHANGE__<LABEL>__API_KEY=...               one account per <LABEL>, with
 *     __SECRET, __EXCHANGE, and if needed __PASSWORD, __SUB_ACCOUNT, __OWNER, __READ_ONLY
 *   EXCHANGE_ACCOUNTS_OWNER=me@example.com       whose they are, unless one says
 *
 * They are read once at start and never changed from the terminal. Each belongs
 * to one user of this server, named by email, and only reads until it says
 * read_only: false. Anything wrong stops the start; a message names the account
 * and the field, never a value.
 */

type Env = Record<string, string | undefined>;

export interface EnvAccountSpec {
  id: string;
  exchange: string;
  label: string;
  /** The email of its owner; null when none is named. */
  owner: string | null;
  readOnly: boolean;
  keys: ExchangeKeys;
}

const FIELDS = ['exchange', 'label', 'owner', 'api_key', 'secret', 'password', 'sub_account', 'read_only'] as const;
type Field = (typeof FIELDS)[number];
const VARIABLE = /^EXCHANGE__([A-Z0-9]+(?:_[A-Z0-9]+)*)__(API_KEY|SECRET|PASSWORD|SUB_ACCOUNT|EXCHANGE|OWNER|READ_ONLY)$/;

const slug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

/** One account from its fields. `name` says which one in a message. */
function toSpec(name: string, fields: Partial<Record<Field, unknown>>, defaultOwner: string | null): EnvAccountSpec {
  const text = (field: Field): string => {
    const v = fields[field];
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string') throw new Error(`${name}: ${field} must be text`);
    return v.trim();
  };
  const label = labelOf(text('label'));
  if (!label || !slug(label)) throw new Error(`${name}: label is missing (letters and digits, for example "binance main")`);
  const readOnly = fields.read_only ?? true;
  if (typeof readOnly !== 'boolean') throw new Error(`${name}: read_only must be true or false`);
  if (!text('exchange')) throw new Error(`${name}: exchange is missing`);
  if (!text('api_key') || !text('secret')) throw new Error(`${name}: api_key and secret are both needed`);
  let exchange: string;
  try {
    exchange = exchangeId(text('exchange'));
  } catch {
    throw new Error(`${name}: exchange is not an exchange id, for example binance`);
  }
  return {
    id: slug(label),
    exchange,
    label,
    owner: text('owner').toLowerCase() || defaultOwner,
    readOnly,
    keys: keyPair({ apiKey: text('api_key'), secret: text('secret'), password: text('password'), subAccount: text('sub_account') }),
  };
}

function fromFile(path: string, defaultOwner: string | null): EnvAccountSpec[] {
  const file = `EXCHANGE_ACCOUNTS_FILE ${path}`;
  let raw: string;
  try {
    const { mode } = statSync(path);
    if (process.platform !== 'win32' && (mode & 0o077) !== 0) {
      throw new KeyError('FORBIDDEN', `${file} can be read by other users of this computer: chmod 600 it`);
    }
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof KeyError) throw new Error(error.message);
    throw new Error(`${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // The parser's own message quotes the text around the mistake: that may be a key.
    throw new Error(`${file} is not valid JSON`);
  }
  const accounts = parsed && typeof parsed === 'object' ? (parsed as { accounts?: unknown }).accounts : undefined;
  if (!Array.isArray(accounts)) throw new Error(`${file} must be {"accounts": [...]}`);
  return accounts.map((entry: unknown, i) => {
    const name = `${file}, account ${i + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${name} must be an object`);
    if (Object.keys(entry).some((k) => !(FIELDS as readonly string[]).includes(k))) {
      throw new Error(`${name} has a field this server does not know; it takes ${FIELDS.join(', ')}`);
    }
    return toSpec(name, entry, defaultOwner);
  });
}

function fromVariables(env: Env, defaultOwner: string | null): EnvAccountSpec[] {
  const byLabel = new Map<string, Partial<Record<Field, unknown>>>();
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith('EXCHANGE__') || value === undefined) continue;
    const m = VARIABLE.exec(name);
    if (!m) throw new Error(`${name} is not a setting this server knows: use EXCHANGE__<LABEL>__API_KEY, __SECRET, __EXCHANGE, __PASSWORD, __SUB_ACCOUNT, __OWNER or __READ_ONLY`);
    const label = m[1]!;
    const fields = byLabel.get(label) ?? { label: label.toLowerCase().replace(/_/g, ' ') };
    const field = m[2]!.toLowerCase() as Field;
    if (field === 'read_only') {
      const flag = value.trim().toLowerCase();
      if (flag !== 'true' && flag !== 'false') throw new Error(`${name} must be true or false`);
      fields.read_only = flag === 'true';
    } else fields[field] = value;
    byLabel.set(label, fields);
  }
  return [...byLabel].map(([label, fields]) => toSpec(`EXCHANGE__${label}`, fields, defaultOwner));
}

/** The accounts set in the environment and the accounts file. Throws on anything wrong. */
export function readEnvAccounts(env: Env = process.env): EnvAccountSpec[] {
  const defaultOwner = env.EXCHANGE_ACCOUNTS_OWNER?.trim().toLowerCase() || null;
  const path = env.EXCHANGE_ACCOUNTS_FILE?.trim();
  const specs = [...(path ? fromFile(path, defaultOwner) : []), ...fromVariables(env, defaultOwner)];
  const seen = new Set<string>();
  for (const s of specs) {
    if (seen.has(s.id)) throw new Error(`two exchange accounts of this server are called "${s.id}": give each its own label`);
    seen.add(s.id);
  }
  return specs;
}

/** A user of this server; with ssoUserId when they also sign in through SSO. */
export interface EnvAccountOwner {
  userId: string;
  ssoUserId: string | null;
}

export type EnvAccount = Omit<EnvAccountSpec, 'owner'> & { owner: EnvAccountOwner };

/**
 * Name each account's owner once, at start. An email nobody has here stops the
 * start: were it looked up later, whoever registers that email first would get
 * the keys.
 */
export async function bindEnvAccounts(
  specs: readonly EnvAccountSpec[],
  users: {
    /** The owner of a local install, whose accounts need no owner named; null on a shared server. */
    installOwner(): Promise<EnvAccountOwner | null>;
    byEmail(email: string): Promise<EnvAccountOwner | null>;
  },
): Promise<EnvAccount[]> {
  const out: EnvAccount[] = [];
  for (const spec of specs) {
    const owner = spec.owner ? await users.byEmail(spec.owner) : await users.installOwner();
    if (!owner) {
      throw new Error(
        spec.owner
          ? `exchange account "${spec.id}": nobody on this server has the email of its owner; register that account first`
          : `exchange account "${spec.id}" needs an owner: set EXCHANGE_ACCOUNTS_OWNER to the email of an account on this server`,
      );
    }
    out.push({ ...spec, owner });
  }
  return out;
}

export function createEnvSource(accounts: readonly EnvAccount[]): KeySource {
  const mine = (owner: KeyOwner) => accounts.filter((a) => (owner.kind === 'local' ? a.owner.userId === owner.userId : a.owner.ssoUserId === owner.ssoUserId));
  const toAccount = (a: EnvAccount): ExchangeAccount => ({
    id: `env:${a.id}`,
    exchange: a.exchange,
    label: a.label,
    read_only: a.readOnly,
    access_level: null,
    shared: false,
    source: 'env',
    ...(isSandboxKey(a.keys.apiKey) ? { sandbox: true } : {}),
  });
  return {
    id: 'env',
    label: "This server's settings",
    accepts: (owner) => mine(owner).length > 0,
    writable: () => false,
    list: async (owner) => mine(owner).map(toAccount),
    async resolve(owner, localId, want, exchange) {
      const account = mine(owner).find((a) => a.id === localId);
      if (!account) throw new KeyError('NOT_FOUND', "no such account in this server's settings");
      onlyOf(account.exchange, exchange);
      if (want === 'trade' && account.readOnly) throw new KeyError('FORBIDDEN', 'this account can only read');
      return account.keys;
    },
  };
}
