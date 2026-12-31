import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { AccountGrant, ExchangeAccount } from '@profitmaker/types/contract';
import ExchangeAccounts from './ExchangeAccounts';
import type { AccountSession } from './ExchangeAccounts';

afterEach(cleanup);
const tick = async () => {
  await new Promise((r) => setTimeout(r, 0));
  flush();
};
const KEYCHAIN = { id: 'keychain', label: 'This computer', writable: true };
const DB = { id: 'db', label: "This server's database", writable: true };
const ENV = { id: 'env', label: "This server's settings", writable: false };
const KEYBOOK = { id: 'keybook', label: 'KeyBook', writable: false };
const HOSTED = { id: 'auth', label: 'MarketMaker account', writable: true, shareable: true };

const cloud = (over: Partial<ExchangeAccount> = {}): ExchangeAccount => ({
  id: 'c1',
  exchange: 'bybit',
  label: 'Main',
  read_only: false,
  access_level: 'trade',
  shared: false,
  key_suffix: 'x4Kq',
  has_read_key: false,
  created_ts_us: 1_765_000_000_000_000 as ExchangeAccount['created_ts_us'],
  ...over,
});

interface Options {
  accounts?: ExchangeAccount[];
  sources?: unknown[];
  session?: AccountSession['state'];
  /** Signed in with an email on this server. */
  here?: boolean;
  identity?: string | null;
  owner?: string | null;
  grants?: AccountGrant[];
  /** Sources that did not give their accounts. */
  unavailable?: { source: string; label: string; message: string }[];
  answers?: Record<string, (input: Record<string, unknown>) => unknown>;
}

/** The panel over a bus that answers as the server does; the list changes only through the bus. */
function setup(o: Options = {}) {
  const [accounts, setAccounts] = createSignal<readonly ExchangeAccount[]>(o.accounts ?? []);
  const [identity, setIdentity] = createSignal<string | null>(o.identity === undefined ? 'page' : o.identity);
  const [owner, setOwner] = createSignal<string | null>(o.owner === undefined ? identity() : o.owner);
  const [session, setSession] = createSignal<AccountSession | undefined>(o.session && { state: o.session, here: o.here === true, signIn: vi.fn() });
  const [open, setOpen] = createSignal(true);
  const [unavailable, setUnavailable] = createSignal(o.unavailable ?? []);
  const answers: NonNullable<Options['answers']> = {
    'accounts.sources': () => ({ sources: o.sources ?? [KEYCHAIN] }),
    'accounts.create': (i) => ({ id: i.source === 'keychain' ? 'keychain:n1' : 'n1', exchange: i.exchange, label: i.label ?? null, read_only: i.read_only === true, access_level: null, shared: false, ...(i.source === 'keychain' ? { source: 'keychain' } : { key_suffix: 'n3w1' }) }),
    'accounts.update': (i) => {
      const { created_ts_us: _date, key_suffix: _suffix, ...a } = accounts().find((x) => x.id === i.account_id)!;
      return {
        ...a,
        ...(i.label === undefined ? {} : { label: i.label || null }),
        ...(i.read_only === undefined ? {} : { read_only: i.read_only }),
        ...(i.read_key ? { has_read_key: true } : {}),
        ...(i.api_key ? { key_suffix: String(i.api_key).slice(-4) } : {}),
      };
    },
    'accounts.remove': (i) => ({ account_id: i.account_id }),
    'accounts.grants': (i) => ({ account_id: i.account_id, grants: o.grants ?? [] }),
    'accounts.share': (i) => ({ account_id: i.account_id, grant: { id: 'g-new', email: i.email, access_level: i.access_level } }),
    'accounts.revoke': (i) => ({ account_id: i.account_id }),
    ...o.answers,
  };
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    const answer = answers[name];
    if (!answer) throw new Error(name);
    return answer(input);
  });
  const bus = {
    accounts,
    accountsOwner: owner,
    accountsUnavailable: unavailable,
    query,
    reloadAccounts: vi.fn(async () => undefined),
    upsertAccount: vi.fn((a: ExchangeAccount) => setAccounts((l) => (l.some((x) => x.id === a.id) ? l.map((x) => (x.id === a.id ? a : x)) : [...l, a]))),
    dropAccount: vi.fn((id: string) => setAccounts((l) => l.filter((x) => x.id !== id))),
  };
  const onNewKeys = vi.fn();
  render(() => <ExchangeAccounts open={open()} onOpenChange={setOpen} bus={bus as never} identity={identity} session={session()} tz="UTC" onNewKeys={onNewKeys} />);
  flush();
  /** The commands that change something, without the reads of the panel. */
  const sent = () => query.mock.calls.filter(([name]) => name !== 'accounts.sources' && name !== 'accounts.grants');
  return { query, bus, sent, onNewKeys, setAccounts, setUnavailable, setIdentity, setOwner, setSession, setOpen, session };
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => {
  fireEvent.input(input(label), { target: { value } });
  flush();
};
const press = (el: Element) => {
  fireEvent.click(el);
  flush();
};
const submit = async (form: string) => {
  fireEvent.submit(document.querySelector(form)!);
  await tick();
  await tick();
};
const row = (id: string) => document.querySelector(`[data-pm-exchange-account="${id}"]`);
const refusal = (code: string, text: string) => () => {
  throw Object.assign(new Error(text), { code });
};
/** An answer the test gives when it wants to. */
function later<T>() {
  let give!: (value: T) => void;
  const promise = new Promise<T>((r) => (give = r));
  return { promise, give };
}

describe('Exchange accounts of a self-hosted server', () => {
  it('asks where to keep the keys only when there is a choice', async () => {
    const { sent } = setup({ session: 'in', identity: 'sso:1', sources: [HOSTED, DB, ENV] });
    await tick();
    const places = [...document.querySelectorAll<HTMLInputElement>('[data-pm-account-place] input')];
    expect(places.map((p) => [p.value, p.checked])).toEqual([['auth', true], ['db', false]]);
    press(places[1]!);
    input('API key').value = 'k-1';
    input('Secret').value = 's-1';
    await submit('[data-pm-add-account]');
    expect(sent()[0]).toMatchObject(['accounts.create', { source: 'db', api_key: 'k-1' }]);
    cleanup();

    const only = setup({ session: 'in', here: true, identity: 'email:u1', sources: [DB] });
    await tick();
    expect(document.querySelector('[data-pm-account-place]')).toBeNull();
    input('API key').value = 'k-2';
    input('Secret').value = 's-2';
    await submit('[data-pm-add-account]');
    expect(only.sent()[0]).toMatchObject(['accounts.create', { source: 'db' }]);
  });

  it('says where the keys of each account are', async () => {
    const accounts = [cloud({ id: 'a' }), cloud({ id: 'db:1', source: 'db' }), cloud({ id: 'env:x', source: 'env', read_only: true })];
    setup({ session: 'in', identity: 'sso:1', sources: [HOSTED, DB, ENV], accounts });
    await tick();
    expect(row('a')!.textContent).toContain('MarketMaker account');
    expect(row('db:1')!.textContent).toContain('server database');
    expect(row('env:x')!.textContent).toContain('server settings');
    // What the settings hold is changed there, not here.
    expect(row('db:1')!.querySelectorAll('button').length).toBeGreaterThan(0);
    expect(row('env:x')!.querySelectorAll('button')).toHaveLength(0);
    cleanup();

    setup({ session: 'in', identity: 'sso:1', sources: [HOSTED], accounts: [cloud({ id: 'a' })] });
    await tick();
    expect(row('a')!.textContent).not.toContain('MarketMaker account');
  });

  it('shows how to add an account in the settings where that is the only place', async () => {
    setup({ session: 'in', here: true, identity: 'email:u1', sources: [ENV] });
    await tick();
    expect(document.querySelector('[data-pm-add-account]')).toBeNull();
    expect(screen.queryByText(/has no place to keep exchange keys/)).toBeNull();
    expect(document.querySelector('[data-pm-accounts-from-settings] a')!.getAttribute('href')).toContain('docs/key-sources.md');
  });

  it('names a locked KeyBook next to the other accounts, and asks it again', async () => {
    const locked = { source: 'keybook', label: 'KeyBook', message: 'KeyBook is locked. Unlock it to use its accounts' };
    const { bus, setUnavailable, setAccounts } = setup({ sources: [KEYCHAIN, KEYBOOK], accounts: [cloud({ id: 'keychain:1', source: 'keychain' })], unavailable: [locked] });
    await tick();
    expect(row('keychain:1')).toBeTruthy();
    const said = document.querySelector('[data-pm-accounts-unavailable="keybook"]')!;
    expect(said.textContent).toContain('KeyBook is locked');
    const before = bus.reloadAccounts.mock.calls.length;
    press(said.querySelector('button')!);
    expect(bus.reloadAccounts.mock.calls.length).toBe(before + 1);
    setUnavailable([]);
    setAccounts((l) => [...l, cloud({ id: 'keybook:e1', source: 'keybook', attended: true })]);
    await tick();
    expect(document.querySelector('[data-pm-accounts-unavailable]')).toBeNull();
    expect(row('keybook:e1')!.textContent).toContain('KeyBook');
    expect(row('keybook:e1')!.querySelectorAll('button')).toHaveLength(0);
  });

  it('says how accounts get into KeyBook, and does not call an unread vault empty', async () => {
    setup({ sources: [KEYBOOK], unavailable: [{ source: 'keybook', label: 'KeyBook', message: 'KeyBook is locked' }] });
    await tick();
    expect(document.querySelector('[data-pm-accounts-from-keybook] a')!.getAttribute('href')).toContain('docs/key-sources.md#keybook');
    expect(screen.queryByText(/has no place to keep exchange keys/)).toBeNull();
    expect(screen.queryByText('No accounts yet.')).toBeNull();
    cleanup();

    setup({ sources: [KEYCHAIN, KEYBOOK] });
    await tick();
    expect(screen.getByText(/^The keys you add stay in/)).toBeTruthy();
    expect(screen.getByText('No accounts yet.')).toBeTruthy();
  });

  it('asks for the sign-in of this server, not a MarketMaker one', async () => {
    setup({ session: 'out', here: true, identity: null, sources: [] });
    await tick();
    expect(screen.getByText('Sign in to see your exchange accounts and add new ones.')).toBeTruthy();
  });
});

describe('Exchange accounts of a local install', () => {
  it('saves keys to the keychain from the inputs and clears them', async () => {
    const { sent, bus } = setup();
    await tick();
    type('Account name', 'Main');
    input('API key').value = 'k-123';
    input('Secret').value = 's-456';
    await submit('[data-pm-add-account]');
    expect(sent()).toEqual([['accounts.create', { source: 'keychain', exchange: 'binance', label: 'Main', api_key: 'k-123', secret: 's-456', read_only: false }]]);
    expect(row('keychain:n1')!.textContent).toContain('Main');
    expect(bus.reloadAccounts).toHaveBeenCalledTimes(2);
    // The form is gone with the first account; opened again, it has no keys in it.
    press(document.querySelector('[data-pm-add-account-open]')!);
    expect(input('API key').value).toBe('');
    expect(input('Secret').value).toBe('');
  });

  it('keeps a saved account in the list when only the refresh fails, and says so apart', async () => {
    const { bus } = setup();
    await tick();
    bus.reloadAccounts.mockRejectedValueOnce(new Error('offline'));
    input('API key').value = 'k-1';
    input('Secret').value = 's-1';
    await submit('[data-pm-add-account]');
    expect(row('keychain:n1')).toBeTruthy();
    expect(screen.getByText('The list could not be refreshed: offline')).toBeTruthy();
  });

  it('asks for both keys, and for the passphrase where the exchange has one, before sending anything', async () => {
    const { sent } = setup();
    await tick();
    input('API key').value = 'k-only';
    await submit('[data-pm-add-account]');
    expect(screen.getByRole('alert').textContent).toBe('An API key and a secret are needed.');
    type('Exchange', 'okx');
    input('Secret').value = 's';
    await submit('[data-pm-add-account]');
    expect(screen.getByRole('alert').textContent).toBe('Enter the passphrase of this key, or switch it off.');
    expect(sent()).toEqual([]);
    input('Passphrase').value = 'p';
    await submit('[data-pm-add-account]');
    expect(sent()[0]![1]).toMatchObject({ exchange: 'okx', api_key: 'k-only', secret: 's', password: 'p' });
  });

  it('keeps the typed keys after a refusal, so they can be sent again', async () => {
    setup({ answers: { 'accounts.create': refusal('CONFLICT', 'You already have an account with this name on this exchange. Give it another name.') } });
    await tick();
    input('API key').value = 'k-1';
    input('Secret').value = 's-1';
    await submit('[data-pm-add-account]');
    expect(screen.getByRole('alert').textContent).toContain('Give it another name.');
    expect(input('Secret').value).toBe('s-1');
  });

  it('removes a keychain account after a second click; a MarketMaker account has no buttons there', async () => {
    const { sent } = setup({ accounts: [cloud({ id: 'keychain:a', label: 'Bybit', source: 'keychain' }), cloud({ id: 'c1', label: 'Cloud' })] });
    await tick();
    for (const what of ['Remove', 'Edit', 'Share']) expect(screen.queryByLabelText(`${what} Cloud`)).toBeNull();
    // The keychain is one computer's: nothing to share.
    expect(screen.queryByLabelText('Share Bybit')).toBeNull();
    press(screen.getByLabelText('Remove Bybit'));
    expect(sent()).toEqual([]);
    press(screen.getByText('Remove'));
    await tick();
    expect(sent()).toEqual([['accounts.remove', { account_id: 'keychain:a' }]]);
    expect(row('keychain:a')).toBeNull();
    expect(row('c1')).toBeTruthy();
  });
});

describe('Exchange accounts of a MarketMaker sign-in', () => {
  const hosted = (o: Options = {}) => setup({ sources: [HOSTED], session: 'in', identity: 'sso:s1', ...o });

  it('adds an account to the MarketMaker account', async () => {
    const { sent } = hosted();
    await tick();
    input('API key').value = 'k-1';
    input('Secret').value = 's-1';
    press(screen.getByLabelText('Read only'));
    press(screen.getByText('Add account'));
    await submit('[data-pm-add-account]');
    expect(sent()).toEqual([['accounts.create', { source: 'auth', exchange: 'binance', api_key: 'k-1', secret: 's-1', read_only: true }]]);
    expect(row('n1')!.textContent).toContain('read only');
  });

  it('renames an account and sends only what changed', async () => {
    const { sent, onNewKeys, bus } = hosted({ accounts: [cloud()] });
    await tick();
    press(screen.getByLabelText('Edit Main'));
    expect(document.querySelector('[data-pm-edit-account]')!.textContent).toContain('The API key ends in x4Kq.');
    type('New account name', ' Second ');
    await submit('[data-pm-edit-account]');
    expect(sent()).toEqual([['accounts.update', { account_id: 'c1', label: 'Second' }]]);
    expect(row('c1')!.textContent).toContain('Second');
    // What the answer leaves out is kept.
    expect(bus.accounts()[0]!.key_suffix).toBe('x4Kq');
    expect(onNewKeys).not.toHaveBeenCalled();
    expect(document.querySelector('[data-pm-edit-account]')).toBeNull();
  });

  it('closes the edit without a request when nothing changed', async () => {
    const { sent } = hosted({ accounts: [cloud()] });
    await tick();
    press(screen.getByLabelText('Edit Main'));
    await submit('[data-pm-edit-account]');
    expect(sent()).toEqual([]);
    expect(document.querySelector('[data-pm-edit-account]')).toBeNull();
  });

  it('replaces the keys, drops the old passphrase and tells the page', async () => {
    const { sent, onNewKeys } = hosted({ accounts: [cloud()] });
    await tick();
    press(screen.getByLabelText('Edit Main'));
    press(screen.getByLabelText('Replace the API key'));
    input('New API key').value = 'new-key-9Zz1';
    input('New Secret').value = 'new-secret';
    await submit('[data-pm-edit-account]');
    expect(sent()).toEqual([['accounts.update', { account_id: 'c1', password: '', api_key: 'new-key-9Zz1', secret: 'new-secret' }]]);
    expect(onNewKeys).toHaveBeenCalledTimes(1);
    press(screen.getByLabelText('Edit Main'));
    expect(document.querySelector('[data-pm-edit-account]')!.textContent).toContain('The API key ends in 9Zz1.');
  });

  it('keeps a half-typed name when the list arrives again', async () => {
    const { setAccounts } = hosted({ accounts: [cloud()] });
    await tick();
    press(screen.getByLabelText('Edit Main'));
    type('New account name', 'Half');
    setAccounts([cloud({ has_read_key: true })]);
    flush();
    expect(input('New account name').value).toBe('Half');
  });

  it('asks for a read-only key before it shares for reading, and sends the key first', async () => {
    const { sent, bus } = hosted({ accounts: [cloud()] });
    await tick();
    press(screen.getByLabelText('Share Main'));
    await tick();
    expect(screen.getByText('Nobody else has access.')).toBeTruthy();
    type('Email to share with', 'friend@example.com');
    await submit('[data-pm-share-account]');
    expect(screen.getByRole('alert').textContent).toContain('Add a read-only key first');
    expect(sent()).toEqual([]);
    input('Read-only API key').value = 'r-key';
    input('Read-only Secret').value = 'r-secret';
    await submit('[data-pm-share-account]');
    expect(sent()).toEqual([
      ['accounts.update', { account_id: 'c1', read_key: { api_key: 'r-key', secret: 'r-secret' } }],
      ['accounts.share', { account_id: 'c1', email: 'friend@example.com', access_level: 'read' }],
    ]);
    expect(document.querySelector('[data-pm-grant="g-new"]')!.textContent).toContain('can read');
    expect(bus.accounts()[0]!.has_read_key).toBe(true);
    // The key is saved: its inputs are gone, and the form stays for the next person.
    expect(document.querySelector('[data-pm-read-key]')).toBeNull();
    expect(input('Email to share with').value).toBe('');
  });

  it('shares for trading without a read-only key', async () => {
    const { sent } = hosted({ accounts: [cloud()] });
    await tick();
    press(screen.getByLabelText('Share Main'));
    await tick();
    press(screen.getByText('Can trade'));
    expect(document.querySelector('[data-pm-read-key]')).toBeNull();
    type('Email to share with', 'friend@example.com');
    await submit('[data-pm-share-account]');
    expect(sent()).toEqual([['accounts.share', { account_id: 'c1', email: 'friend@example.com', access_level: 'trade' }]]);
  });

  it('says why a share was refused and keeps the email', async () => {
    hosted({ accounts: [cloud({ has_read_key: true })], answers: { 'accounts.share': refusal('NOT_FOUND', 'No MarketMaker user signs in with this email.') } });
    await tick();
    press(screen.getByLabelText('Share Main'));
    await tick();
    type('Email to share with', 'nobody@example.com');
    await submit('[data-pm-share-account]');
    expect(screen.getByRole('alert').textContent).toBe('No MarketMaker user signs in with this email.');
    expect(input('Email to share with').value).toBe('nobody@example.com');
    // The next thing typed answers the error.
    type('Email to share with', 'somebody@example.com');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers only reading for a read-only account, whatever was granted', async () => {
    hosted({ accounts: [cloud({ read_only: true, has_read_key: true })], grants: [{ id: 'g1', email: 'a@example.com', access_level: 'trade' }] });
    await tick();
    press(screen.getByLabelText('Share Main'));
    await tick();
    expect(screen.queryByText('Can trade')).toBeNull();
    expect(document.querySelector('[data-pm-grant="g1"]')!.textContent).toContain('can read');
  });

  it('ends the access of a person', async () => {
    const { sent } = hosted({ accounts: [cloud({ has_read_key: true })], grants: [{ id: 'g1', email: 'a@example.com', access_level: 'read' }] });
    await tick();
    press(screen.getByLabelText('Share Main'));
    await tick();
    press(screen.getByLabelText('End access for a@example.com'));
    await tick();
    expect(sent()).toEqual([['accounts.revoke', { account_id: 'c1', grant_id: 'g1' }]]);
    expect(document.querySelector('[data-pm-grant]')).toBeNull();
    expect(screen.getByText('Nobody else has access.')).toBeTruthy();
  });

  it('warns that removing ends the access of other people too', async () => {
    const { sent } = hosted({ accounts: [cloud()] });
    await tick();
    press(screen.getByLabelText('Remove Main'));
    expect(document.querySelector('[data-pm-remove-account]')!.textContent).toContain('People you shared it with lose access too.');
    press(screen.getByText('Keep'));
    expect(sent()).toEqual([]);
    expect(row('c1')).toBeTruthy();
  });

  it('leaves an account shared by somebody else to its owner', async () => {
    hosted({ accounts: [cloud({ id: 's1', label: 'Theirs', shared: true, access_level: 'read' })] });
    await tick();
    expect(row('s1')!.textContent).toContain('bybit · read only · shared with you');
    for (const what of ['Remove', 'Edit', 'Share']) expect(screen.queryByLabelText(`${what} Theirs`)).toBeNull();
  });
});

describe('Exchange accounts and the sign-in', () => {
  const hosted = (o: Options = {}) => setup({ sources: [HOSTED], session: 'in', identity: 'sso:s1', ...o });

  it('asks a visitor to sign in and reads nothing', async () => {
    const { query, bus, session } = hosted({ session: 'out', identity: null });
    await tick();
    press(screen.getByText('Sign in'));
    expect(session()!.signIn).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
    expect(bus.reloadAccounts).not.toHaveBeenCalled();
  });

  it('asks to sign in again when the server refuses the session', async () => {
    hosted({ accounts: [cloud()], answers: { 'accounts.remove': refusal('UNAUTHORIZED', 'Sign in again') } });
    await tick();
    press(screen.getByLabelText('Remove Main'));
    press(screen.getByText('Remove'));
    await tick();
    expect(document.querySelector('[data-pm-accounts-sign-in]')!.textContent).toContain('Your sign-in has expired.');
    expect(row('c1')).toBeNull();
  });

  it('keeps an open form when the session is only refreshed', async () => {
    const { setSession } = hosted({ accounts: [cloud()] });
    await tick();
    press(screen.getByLabelText('Edit Main'));
    type('New account name', 'Half');
    setSession({ state: 'in', signIn: vi.fn() });
    flush();
    expect(input('New account name').value).toBe('Half');
  });

  it('drops an answer that comes after another user signed in', async () => {
    const answer = later<ExchangeAccount>();
    const { bus, setIdentity, setOwner, setAccounts } = hosted({ accounts: [cloud()], answers: { 'accounts.update': () => answer.promise } });
    await tick();
    press(screen.getByLabelText('Edit Main'));
    type('New account name', 'Second');
    await submit('[data-pm-edit-account]');
    setIdentity('sso:s2');
    setOwner('sso:s2');
    setAccounts([]);
    flush();
    answer.give(cloud({ label: 'Second' }));
    await tick();
    expect(bus.upsertAccount).not.toHaveBeenCalled();
    expect(bus.accounts()).toEqual([]);
  });

  it('does not show the accounts of the user before', async () => {
    hosted({ accounts: [cloud()], owner: 'sso:before' });
    await tick();
    expect(row('c1')).toBeNull();
    expect(screen.getByText('Reading your accounts…')).toBeTruthy();
  });

  it('reads the sources again after a failure', async () => {
    let fails = true;
    hosted({
      accounts: [cloud()],
      answers: {
        'accounts.sources': () => {
          if (fails) throw new Error('offline');
          return { sources: [HOSTED] };
        },
      },
    });
    await tick();
    expect(screen.getByText(/Accounts cannot be changed now: offline/)).toBeTruthy();
    expect(screen.queryByLabelText('Edit Main')).toBeNull();
    fails = false;
    press(screen.getByText('Try again'));
    await tick();
    expect(screen.getByLabelText('Edit Main')).toBeTruthy();
  });

  it('says when the server keeps no keys', async () => {
    hosted({ sources: [] });
    await tick();
    expect(screen.getByText(/This server has no place to keep exchange keys/)).toBeTruthy();
    expect(document.querySelector('[data-pm-add-account]')).toBeNull();
  });

  it('shows the sub-account field only for exchanges that need it (CEX.IO)', async () => {
    const { sent } = setup();
    await tick();
    expect(screen.queryByLabelText('Sub-account')).toBeNull();

    type('Exchange', 'cex');
    expect(screen.getByLabelText('Sub-account')).toBeTruthy();
    input('API key').value = 'cex-k';
    input('Secret').value = 'cex-s';
    await submit('[data-pm-add-account]');
    expect(screen.getByRole('alert').textContent).toBe('Enter the sub-account name, or mark the account read only.');
    expect(sent()).toEqual([]);

    // Read-only CEX.IO accounts do not need a sub-account; trading ones send it.
    type('Sub-account', ' sub1 ');
    await submit('[data-pm-add-account]');
    expect(sent()[0]).toEqual([
      'accounts.create',
      { source: 'keychain', exchange: 'cex', api_key: 'cex-k', secret: 'cex-s', sub_account: 'sub1', read_only: false },
    ]);

    // Switching away from cex hides the field and never sends sub_account.
    press(document.querySelector('[data-pm-add-account-open]')!);
    type('Exchange', 'cex');
    type('Sub-account', 'leftover');
    type('Exchange', 'binance');
    expect(screen.queryByLabelText('Sub-account')).toBeNull();
    input('API key').value = 'bn-k';
    input('Secret').value = 'bn-s';
    await submit('[data-pm-add-account]');
    expect(sent()[1]).toEqual([
      'accounts.create',
      { source: 'keychain', exchange: 'binance', api_key: 'bn-k', secret: 'bn-s', read_only: false },
    ]);
  });

  it('allows adding a read-only CEX.IO account without a sub-account and editing sub-account on cex only', async () => {
    const { sent } = hosted({
      accounts: [cloud({ id: 'c1', exchange: 'bybit', label: 'Bybit' }), cloud({ id: 'c2', exchange: 'cex', label: 'CEX' })],
    });
    await tick();

    // Non-cex edit form does not show Sub-account.
    press(screen.getByLabelText('Edit Bybit'));
    expect(screen.queryByLabelText('Sub-account')).toBeNull();

    // cex edit form shows Sub-account and updates it without replacing keys.
    press(screen.getByLabelText('Edit CEX'));
    expect(screen.getByLabelText('Sub-account')).toBeTruthy();
    type('Sub-account', ' sub2 ');
    await submit('[data-pm-edit-account]');
    expect(sent()[0]).toEqual(['accounts.update', { account_id: 'c2', sub_account: 'sub2' }]);

    // Share form for cex read-only key does not ask for a sub-account.
    press(screen.getByLabelText('Share CEX'));
    await tick();
    expect(screen.queryByLabelText('Sub-account')).toBeNull();

    // Adding a read-only CEX.IO account succeeds without a sub-account.
    press(document.querySelector('[data-pm-add-account-open]')!);
    type('Exchange', 'cex');
    input('API key').value = 'ro-k';
    input('Secret').value = 'ro-s';
    press(screen.getByLabelText('Read only'));
    await submit('[data-pm-add-account]');
    expect(sent()[1]).toEqual([
      'accounts.create',
      { source: 'auth', exchange: 'cex', api_key: 'ro-k', secret: 'ro-s', read_only: true },
    ]);
  });

  it('says that a sub-account is stored, keeps it through other changes and removes it', async () => {
    const { sent, bus } = setup({
      accounts: [cloud({ id: 'keychain:a', exchange: 'cex', label: 'CEX', source: 'keychain', has_sub_account: true })],
      answers: {
        'accounts.update': (i) => ({ ...bus.accounts()[0]!, ...(i.label ? { label: i.label } : {}), ...(i.sub_account === undefined ? {} : { has_sub_account: i.sub_account !== '' }) }),
      },
    });
    await tick();
    const form = () => document.querySelector('[data-pm-edit-account]')!;

    press(screen.getByLabelText('Edit CEX'));
    expect(form().textContent).toContain('A sub-account name is stored.');
    type('New account name', 'Desk');
    await submit('[data-pm-edit-account]');
    expect(sent()).toEqual([['accounts.update', { account_id: 'keychain:a', label: 'Desk' }]]);

    press(screen.getByLabelText('Edit Desk'));
    type('Sub-account', 'half-typed');
    press(screen.getByLabelText('Remove the stored sub-account'));
    expect(input('Sub-account').disabled).toBe(true);
    await submit('[data-pm-edit-account]');
    expect(sent()[1]).toEqual(['accounts.update', { account_id: 'keychain:a', sub_account: '' }]);

    press(screen.getByLabelText('Edit Desk'));
    expect(form().textContent).not.toContain('A sub-account name is stored.');
    expect(screen.queryByLabelText('Remove the stored sub-account')).toBeNull();
    expect(input('Sub-account').placeholder).toBe('None stored');
  });

  it('lets the owner take the removal back after a refresh says that no sub-account is stored', async () => {
    const cex = cloud({ id: 'keychain:a', exchange: 'cex', label: 'CEX', source: 'keychain', has_sub_account: true });
    const { sent, setAccounts } = setup({ accounts: [cex] });
    await tick();
    press(screen.getByLabelText('Edit CEX'));
    press(screen.getByLabelText('Remove the stored sub-account'));
    setAccounts([{ ...cex, has_sub_account: false }]);
    flush();
    press(screen.getByLabelText('Remove the stored sub-account'));
    expect(input('Sub-account').disabled).toBe(false);
    type('Sub-account', 'desk-8');
    await submit('[data-pm-edit-account]');
    expect(sent()).toEqual([['accounts.update', { account_id: 'keychain:a', sub_account: 'desk-8' }]]);
  });

  it('offers to remove a sub-account where the server cannot tell, but not where none is stored', async () => {
    hosted({ sources: [HOSTED, DB], accounts: [cloud({ id: 'db:a', exchange: 'cex', label: 'Here', source: 'db' }), cloud({ id: 'c2', exchange: 'cex', label: 'Central', has_sub_account: false }), cloud({ id: 'db:b', label: 'Bybit', source: 'db', has_sub_account: true })] });
    await tick();
    press(screen.getByLabelText('Edit Here'));
    expect(document.querySelector('[data-pm-edit-account]')!.textContent).not.toContain('is stored.');
    expect(screen.getByLabelText('Remove the stored sub-account')).toBeTruthy();
    press(screen.getByLabelText('Edit Central'));
    expect(screen.queryByLabelText('Remove the stored sub-account')).toBeNull();
    press(screen.getByLabelText('Edit Bybit'));
    expect(screen.queryByLabelText('Remove the stored sub-account')).toBeNull();
  });

  it('shows a Sandbox mark next to sandbox account names only and updates it when keys change (#505)', async () => {
    const live = cloud({ id: 'c1', label: 'Live Desk' });
    const virtual = cloud({ id: 'c2', label: 'Virtual Desk', sandbox: true });
    const { bus } = hosted({
      accounts: [live, virtual],
      answers: {
        'accounts.update': (i) => {
          const base = bus.accounts().find((x) => x.id === i.account_id)!;
          const { sandbox: _old, ...rest } = base;
          const isSandbox = typeof i.api_key === 'string' && i.api_key.startsWith('mk_live_');
          return {
            ...rest,
            ...(i.label === undefined ? {} : { label: i.label || null }),
            ...(isSandbox ? { sandbox: true } : {}),
          };
        },
      },
    });
    await tick();

    expect(row('c1')!.querySelector('[data-pm-sandbox]')).toBeNull();
    expect(row('c1')!.textContent).not.toContain('Sandbox');
    expect(row('c2')!.querySelector('[data-pm-sandbox]')?.textContent).toBe('Sandbox');

    // Renaming a sandbox account keeps its Sandbox mark even if the update response omits sandbox.
    press(screen.getByLabelText('Edit Virtual Desk'));
    type('New account name', 'Paper Desk');
    await submit('[data-pm-edit-account]');
    expect(row('c2')!.querySelector('[data-pm-sandbox]')?.textContent).toBe('Sandbox');

    // Replacing a sandbox key with a live key clears the Sandbox mark immediately.
    press(screen.getByLabelText('Edit Paper Desk'));
    press(screen.getByLabelText('Replace the API key'));
    input('New API key').value = 'live-key-9999';
    input('New Secret').value = 'live-secret-9999';
    await submit('[data-pm-edit-account]');
    expect(row('c2')!.querySelector('[data-pm-sandbox]')).toBeNull();
    expect(row('c2')!.textContent).not.toContain('Sandbox');

    // Replacing a live key with an mk_live_ key shows the Sandbox mark immediately.
    press(screen.getByLabelText('Edit Live Desk'));
    press(screen.getByLabelText('Replace the API key'));
    input('New API key').value = 'mk_live_replaced_key';
    input('New Secret').value = 'mk_live_replaced_key';
    await submit('[data-pm-edit-account]');
    expect(row('c1')!.querySelector('[data-pm-sandbox]')?.textContent).toBe('Sandbox');
  });

  it('says when an exchange is not supported yet and blocks saving (#466)', async () => {
    const { sent } = setup();
    await tick();
    const button = () => document.querySelector('[data-pm-add-account] button[type="submit"]') as HTMLButtonElement;

    type('Exchange', ' Hyperliquid ');
    const alert = document.querySelector('[data-pm-exchange-unsupported]')!;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toBe('hyperliquid accounts are not supported yet (requires privateKey, walletAddress).');
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect(screen.queryByLabelText('Secret')).toBeNull();
    expect(screen.queryByLabelText('Read only')).toBeNull();
    expect(button().disabled).toBe(true);
    await submit('[data-pm-add-account]');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(sent()).toEqual([]);

    type('Exchange', 'coinmate');
    expect(document.querySelector('[data-pm-exchange-unsupported]')?.textContent).toBe(
      'coinmate accounts are not supported yet (requires uid).',
    );
    expect(button().disabled).toBe(true);

    // Switching back to a supported exchange restores key fields and allows saving.
    type('Exchange', 'binance');
    expect(document.querySelector('[data-pm-exchange-unsupported]')).toBeNull();
    expect(button().disabled).toBe(false);
    input('API key').value = 'bn-k';
    input('Secret').value = 'bn-s';
    await submit('[data-pm-add-account]');
    expect(sent()).toEqual([
      ['accounts.create', { source: 'keychain', exchange: 'binance', api_key: 'bn-k', secret: 'bn-s', read_only: false }],
    ]);
  });
});
