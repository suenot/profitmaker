import type { ExchangeAccount } from '@profitmaker/types/contract';
import { isSandboxKey } from '../services/sandbox';
import { KeybookRefused, type Keybook, type KeybookEntry } from './keybookClient';
import { exchangeId, keyPair, labelOf, onlyOf } from './shape';
import { KeyError, type ExchangeKeys, type KeyAccess, type KeyOwner, type KeySource } from './types';

/**
 * Exchange accounts in the KeyBook vault of the owner of a local install:
 *
 *   folder   <KEYBOOK_FOLDER>/<exchange>            for example profitmaker/binance
 *            <KEYBOOK_FOLDER>/<exchange>/read-only  the account only reads
 *   name     the label of the account
 *   username, password   the API key and its secret
 *   notes    a line "passphrase: ..." on exchanges that have one, and "sub-account: ..." where orders need one (CEX.IO)
 *
 * KeyBook asks its owner before it gives a secret: once to read, and once more
 * before the first trade. Then the keys stay in memory while they are used. An
 * open terminal reads every few seconds, so a "no" also holds for a while.
 */

/** Keys nobody used for this long are asked for again. */
export const KEEP_IDLE_MS = 15 * 60_000;
/** However busy the account, its keys are asked for again after this long. */
export const KEEP_MAX_MS = 8 * 3_600_000;
/** After a "no", reads do not ask again for this long. An order always asks. */
export const HOLD_MS = 5 * 60_000;
/** A list this fresh is not read again: for the accounts panel, and to find an account whose keys are not in hand. */
const LIST_FRESH_MS = 10_000;
const LIST_KNOWN_MS = 10 * 60_000;
/** After the owner closed the password dialog of a locked vault, reads do not open it again for this long. */
const LOCKED_MS = 60_000;
const LOCKED = 'KeyBook is locked. Unlock it to use its accounts';
const AGAIN = 'The terminal asks again in a few minutes, or when you place an order';

interface Account {
  id: string;
  exchange: string;
  label: string;
  readOnly: boolean;
  apiKey: string;
  complete: boolean;
  hasNotes: boolean;
}

interface Kept {
  want: KeyAccess;
  keys: ExchangeKeys;
  since: number;
  used: number;
}

export interface KeybookSourceDeps {
  keybook: Keybook;
  /** The folder in KeyBook, KEYBOOK_FOLDER. */
  folder: string;
  /** The owner of the local install: the vault is theirs, so nobody else has these accounts. */
  userId: string;
  /** Whether the exchange signs with a passphrase too. */
  needsPassphrase(exchange: string): boolean;
  /** Whether orders and transfers on the exchange need a sub-account name. */
  needsSubAccount?(exchange: string): boolean;
  now?: () => number;
}

export function createKeybookSource(deps: KeybookSourceDeps): KeySource {
  const { keybook, userId, needsPassphrase, needsSubAccount = () => false, now = Date.now } = deps;
  const root = deps.folder.toLowerCase();
  const kept = new Map<string, Kept>();
  const held = new Map<string, { until: number; error: KeyError }>();
  const asking = new Map<string, Promise<ExchangeKeys>>();
  let known: { accounts: Account[]; at: number } | null = null;
  let listing: Promise<Account[]> | null = null;
  let lockedAt = -Infinity;

  const accepts = (owner: KeyOwner) => owner.kind === 'local' && owner.userId === userId;

  function toAccount(e: KeybookEntry): Account | null {
    const [top, exchange, access, ...more] = [e.folder.slice(0, root.length).toLowerCase(), ...e.folder.slice(root.length + 1).split('/')];
    if (top !== root || e.folder[root.length] !== '/' || !exchange || more.length > 0) return null;
    if (access !== undefined && access.toLowerCase() !== 'read-only') return null;
    try {
      return {
        id: e.id,
        exchange: exchangeId(exchange),
        label: labelOf(e.name) ?? exchange,
        readOnly: access !== undefined,
        apiKey: e.username.trim(),
        complete: e.username.trim() !== '' && e.hasPassword,
        hasNotes: e.hasNotes,
      };
    } catch {
      return null;
    }
  }

  const failure = (error: unknown, refused: string): KeyError =>
    error instanceof KeybookRefused ? new KeyError('FORBIDDEN', refused) : new KeyError('UPSTREAM_UNAVAILABLE', 'KeyBook did not answer: check that it is installed and opens');

  /** `quietMs`: how long after a closed password dialog the next one may come. */
  async function accounts(freshMs: number, quietMs: number): Promise<Account[]> {
    if (known && known.at > now() - freshMs) return known.accounts;
    if (now() - lockedAt < quietMs) throw new KeyError('FORBIDDEN', LOCKED);
    listing ??= keybook
      .find(`${root}/`)
      .then((entries) => {
        const found = entries.map(toAccount).filter((a) => a !== null);
        known = { accounts: found, at: now() };
        return found;
      })
      .catch((error: unknown) => {
        if (error instanceof KeybookRefused) lockedAt = now();
        throw failure(error, LOCKED);
      })
      .finally(() => {
        listing = null;
      });
    return listing;
  }

  const hold = (id: string, error: KeyError) => held.set(id, { until: now() + HOLD_MS, error });

  /** A vault that was locked since still has the accounts it had: their use asks for it. */
  const lastKnown = (error: unknown): Account[] => {
    if (known) return known.accounts;
    throw error;
  };

  /** Keys KeyBook gave before, if they are still good for this use. */
  function inHand(a: Account, want: KeyAccess): ExchangeKeys | null {
    const at = now();
    for (const [id, k] of kept) if (at - k.used >= KEEP_IDLE_MS || at - k.since >= KEEP_MAX_MS) kept.delete(id);
    const k = kept.get(a.id);
    // Another API key in the entry: the old pair is of no use.
    if (!k || k.keys.apiKey !== a.apiKey || (want === 'trade' && k.want !== 'trade')) return null;
    k.used = at;
    return k.keys;
  }

  async function ask(owner: KeyOwner, a: Account, want: KeyAccess): Promise<ExchangeKeys> {
    const what = `${want === 'trade' ? 'trade' : 'read balances and orders'} on ${a.exchange}, ${a.label}`;
    const reason = owner.kind === 'local' && owner.agent ? `${what} (asked by the agent)` : what;
    const wantSubAccount = needsSubAccount(a.exchange);
    let keys: ExchangeKeys;
    try {
      const secret = await keybook.secret(a.id, 'password', reason);
      const wantPassphrase = needsPassphrase(a.exchange);
      let notes: string | undefined;
      if (wantPassphrase || (wantSubAccount && (a.hasNotes || want === 'trade'))) {
        const noteKind = wantPassphrase && wantSubAccount ? 'passphrase and sub-account' : wantPassphrase ? 'passphrase' : 'sub-account';
        notes = a.hasNotes ? await keybook.secret(a.id, 'notes', `${noteKind} to ${reason}`) : '';
      }
      let password: string | undefined;
      if (wantPassphrase) {
        password = /^[ \t]*passphrase[ \t]*:[ \t]*(\S[^\r\n]*?)[ \t]*$/im.exec(notes ?? '')?.[1];
        if (!password) throw new KeyError('BAD_REQUEST', `${a.exchange} also needs a passphrase: add a line "passphrase: ..." to the notes of "${a.label}" in KeyBook`);
      }
      let subAccount: string | undefined;
      if (wantSubAccount) {
        subAccount = /^[ \t]*sub[-_ \t]?account[ \t]*:[ \t]*(\S[^\r\n]*?)[ \t]*$/im.exec(notes ?? '')?.[1];
      }
      keys = keyPair({ apiKey: a.apiKey, secret, password, subAccount });
    } catch (error) {
      const said = error instanceof KeyError ? error : failure(error, `KeyBook did not give the keys of "${a.label}": the request was not confirmed. ${AGAIN}`);
      hold(a.id, said);
      throw said;
    }
    const at = now();
    const cachedWant: KeyAccess = want === 'trade' && wantSubAccount && !keys.subAccount ? 'read' : want;
    kept.set(a.id, { want: cachedWant, keys, since: at, used: at });
    held.delete(a.id);
    return keys;
  }

  return {
    id: 'keybook',
    label: 'KeyBook',
    attended: true,
    accepts,
    writable: () => false,
    list: async (owner) =>
      !accepts(owner)
        ? []
        : (await accounts(LIST_FRESH_MS, LIST_FRESH_MS).catch(lastKnown)).map(
            (a): ExchangeAccount => ({
              id: `keybook:${a.id}`,
              exchange: a.exchange,
              label: a.label,
              read_only: a.readOnly,
              access_level: null,
              shared: false,
              source: 'keybook',
              ...(isSandboxKey(a.apiKey) ? { sandbox: true } : {}),
            }),
          ),
    async resolve(owner, localId, want, exchange) {
      const find = (list: Account[]) => (accepts(owner) ? list.find((x) => x.id === localId) : undefined);
      // While the keys are in hand the vault is left alone: a locked one would ask for its password.
      const last = find(known?.accounts ?? []);
      const ready = last && !(want === 'trade' && last.readOnly) && inHand(last, want);
      if (ready) {
        onlyOf(last.exchange, exchange);
        return ready;
      }
      const a = accepts(owner) ? find(await accounts(LIST_KNOWN_MS, want === 'trade' ? 0 : LOCKED_MS).catch(lastKnown)) : undefined;
      if (!a) throw new KeyError('NOT_FOUND', `no such account in the folder "${deps.folder}" of KeyBook`);
      onlyOf(a.exchange, exchange);
      if (want === 'trade' && a.readOnly) throw new KeyError('FORBIDDEN', 'this account can only read');
      if (!a.complete) throw new KeyError('BAD_REQUEST', `"${a.label}" in KeyBook needs the API key as its user name and the secret as its password`);
      const requireSubAccount = (pair: ExchangeKeys) => {
        if (want === 'trade' && needsSubAccount(a.exchange) && !pair.subAccount) {
          throw new KeyError('BAD_REQUEST', `${a.exchange} also needs a sub-account: add a line "sub-account: ..." to the notes of "${a.label}" in KeyBook`);
        }
        return pair;
      };
      const keys = inHand(a, want);
      if (keys) return requireSubAccount(keys);
      // Keys for trading also read: a read waits for the question that is already on the screen.
      const pending = asking.get(`${a.id}|trade`) ?? (want === 'read' ? asking.get(`${a.id}|read`) : undefined);
      if (pending) return requireSubAccount(await pending);
      const no = held.get(a.id);
      if (want === 'read' && no && no.until > now()) throw no.error;
      const question = ask(owner, a, want).finally(() => asking.delete(`${a.id}|${want}`));
      asking.set(`${a.id}|${want}`, question);
      return requireSubAccount(await question);
    },
    forget(localId) {
      // The exchange refused these keys. Asking at once would put a question on the screen with every read.
      if (kept.delete(localId)) hold(localId, new KeyError('FORBIDDEN', `the exchange refused the keys KeyBook gave. ${AGAIN}`));
      if (known) known.at = 0;
    },
  };
}
