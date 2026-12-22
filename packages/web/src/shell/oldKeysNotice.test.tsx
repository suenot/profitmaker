import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import OldKeysNotice from './OldKeysNotice';
import type { AccountSession } from './ExchangeAccounts';

const OLD = ['user-store', 'encryption-salt', 'encryption-hash'];
const left = () => OLD.filter((k) => localStorage.getItem(k) !== null);
const DB = { id: 'db', label: "This server's database", writable: true };
const HOSTED = { id: 'auth', label: 'MarketMaker account', writable: true };
const ENV = { id: 'env', label: "This server's settings", writable: false };
const MAIN = { exchange: 'bybit', key: 'KEY-1', privateKey: 'SECRET-1', email: 'main' };
const OKX = { exchange: 'okx', key: 'KEY-2', privateKey: 'SECRET-2', password: 'PASS-2', email: 'second' };
const LOCKED = { exchange: 'binance', key: 'xx', privateKey: 'yy', email: 'old', isEncrypted: true };

const tick = async () => {
  await new Promise((r) => setTimeout(r, 0));
  flush();
};
const seed = (accounts: unknown[]) => {
  localStorage.setItem('user-store', JSON.stringify({ state: { users: [{ accounts }] } }));
  localStorage.setItem('encryption-salt', 'salt');
  localStorage.setItem('encryption-hash', 'hash');
};

async function setup(o: { accounts: unknown[]; sources?: unknown; session?: AccountSession['state']; create?: (i: Record<string, unknown>) => unknown }) {
  seed(o.accounts);
  const [session, setSession] = createSignal<AccountSession | undefined>(o.session && { state: o.session, signIn: vi.fn() });
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'accounts.sources') {
      if (o.sources instanceof Error) throw o.sources;
      return { sources: o.sources ?? [ENV, DB] };
    }
    if (name !== 'accounts.create') throw new Error(name);
    return o.create?.(input);
  });
  const bus = { query, reloadAccounts: vi.fn(async () => undefined) };
  const add = vi.fn();
  render(() => <OldKeysNotice storage={localStorage} bus={bus as never} notifications={{ add } as never} session={session()} identity={() => 'me'} />);
  flush();
  await tick();
  const sent = () => query.mock.calls.filter(([name]) => name === 'accounts.create').map(([, input]) => input);
  return { query, bus, add, sent, session, setSession };
}
const card = () => document.querySelector('[data-pm-old-keys]');
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  flush();
  await tick();
  await tick();
};

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('OldKeysNotice', () => {
  it('is not there when no account has keys', async () => {
    await setup({ accounts: [{ exchange: 'bybit', email: 'main' }] });
    expect(card()).toBeNull();
  });

  it('names the accounts and where the keys go, and shows no key', async () => {
    await setup({ accounts: [MAIN, OKX] });
    expect(card()!.textContent).toContain('bybit main');
    expect(card()!.textContent).toContain("Import moves the keys to this server's database.");
    expect(document.body.innerHTML).not.toMatch(/KEY-|SECRET-|PASS-/);
  });

  it('asks a guest to sign in and sends nothing', async () => {
    const { session, sent, query, setSession } = await setup({ accounts: [MAIN], session: 'out' });
    expect(query).not.toHaveBeenCalled();
    await press('Sign in to import');
    expect(session()!.signIn).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
    expect(left()).toEqual(OLD);
    setSession({ state: 'in', signIn: vi.fn() });
    flush();
    await tick();
    expect(screen.getByRole('button', { name: 'Import 1 account' })).toBeTruthy();
  });

  it('imports every account and leaves nothing in the browser', async () => {
    const { sent, bus, add } = await setup({ accounts: [MAIN, OKX] });
    await press('Import 2 accounts');
    expect(sent()).toEqual([
      { source: 'db', exchange: 'bybit', label: 'main', api_key: 'KEY-1', secret: 'SECRET-1', read_only: false },
      { source: 'db', exchange: 'okx', label: 'second', api_key: 'KEY-2', secret: 'SECRET-2', password: 'PASS-2', read_only: false },
    ]);
    expect(left()).toEqual([]);
    expect(card()).toBeNull();
    expect(bus.reloadAccounts).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith({ type: 'success', title: '2 accounts imported', message: "The keys are in this server's database now and no longer in this browser." });
  });

  it('keeps an account that failed and says why', async () => {
    const { add } = await setup({
      accounts: [MAIN, OKX],
      create: (i) => {
        if (i.exchange === 'okx') throw new Error('The exchange refused the key.');
      },
    });
    await press('Import 2 accounts');
    expect(card()!.textContent).toContain('Not imported: The exchange refused the key.');
    expect(card()!.textContent).not.toContain('bybit');
    expect(add).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('user-store')).toContain('SECRET-2');
    expect(localStorage.getItem('user-store')).not.toContain('SECRET-1');
    expect(screen.getByRole('button', { name: 'Import 1 account' })).toBeTruthy();
  });

  it('deletes after a confirmation', async () => {
    const { sent } = await setup({ accounts: [MAIN], session: 'out' });
    await press('Delete');
    expect(left()).toEqual(OLD);
    await press('Keep');
    await press('Delete');
    await press('Delete keys');
    expect(left()).toEqual([]);
    expect(card()).toBeNull();
    expect(sent()).toEqual([]);
  });

  it('lets the owner choose the place when there are several', async () => {
    const { sent } = await setup({ accounts: [MAIN], sources: [HOSTED, DB] });
    const select = screen.getByLabelText('Keep the keys in') as HTMLSelectElement;
    expect(select.value).toBe('auth');
    fireEvent.change(select, { target: { value: 'db' } });
    flush();
    await press('Import 1 account');
    expect(sent()[0]).toMatchObject({ source: 'db' });
  });

  it('offers only to delete when the server stores no keys', async () => {
    await setup({ accounts: [MAIN], sources: [ENV] });
    expect(card()!.textContent).toContain('This server does not store exchange keys');
    expect(screen.queryByRole('button', { name: /Import/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('says when the places could not be read and tries again', async () => {
    const { query } = await setup({ accounts: [MAIN], sources: new Error('The server does not answer.') });
    expect(card()!.textContent).toContain('They cannot be imported now: The server does not answer.');
    await press('Try again');
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('does not offer to import locked accounts', async () => {
    await setup({ accounts: [LOCKED] });
    expect(card()!.textContent).toContain('Locked with the master password of the old version.');
    expect(screen.queryByRole('button', { name: /Import/ })).toBeNull();
  });

  it('closes until the next start and keeps the keys', async () => {
    await setup({ accounts: [MAIN] });
    await press('Not now');
    expect(card()).toBeNull();
    expect(left()).toEqual(OLD);
  });

  it('follows another tab', async () => {
    await setup({ accounts: [MAIN] });
    for (const k of OLD) localStorage.removeItem(k);
    window.dispatchEvent(new StorageEvent('storage', { key: 'user-store' }));
    flush();
    expect(card()).toBeNull();
  });
});
