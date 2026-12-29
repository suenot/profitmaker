import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKeychainSource, memorySecretStore, type SecretStore } from './keychainSource';
import { keychainSource, localKeychainStore, setKeychainStoreForTests } from './registry';
import { KeyError } from './types';

/** An in-memory keychain. */
function fakeStore(): SecretStore & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    get: async (n) => items.get(n) ?? null,
    set: async (n, v) => void items.set(n, v),
    delete: async (n) => items.delete(n),
  };
}

const owner = { kind: 'local', userId: 'u1' } as const;
const KEY = 'AKIA-test-key-123456';
const SECRET = 'very-secret-value-987654321';

function make(store = fakeStore()) {
  let t = 1_000_000;
  let n = 0;
  const source = createKeychainSource(() => store, { now: () => t, newId: () => `id${++n}`, ttlMs: 60_000 });
  return { source, store, tick: (ms: number) => (t += ms) };
}

describe('keychain key source', () => {
  it('keeps keys in their own item and lists metadata only', async () => {
    const { source, store } = make();
    const account = await source.create!(owner, { exchange: 'Binance', label: ' main ', apiKey: KEY, secret: SECRET, readOnly: false });
    expect(account).toEqual({ id: 'keychain:id1', exchange: 'binance', label: 'main', read_only: false, access_level: null, shared: false, source: 'keychain', has_sub_account: false, created_ts_us: 1_000_000_000 });
    expect(JSON.parse(store.items.get('account:id1')!)).toEqual({ apiKey: KEY, secret: SECRET });
    const listed = JSON.stringify(await source.list(owner));
    expect(listed).not.toContain(KEY);
    expect(listed).not.toContain(SECRET);
    expect(store.items.get('accounts:u1')).not.toContain(SECRET);
  });

  it('resolves for read and trade, refuses trade on read-only keys, caches for a while', async () => {
    const { source, tick, store } = make();
    await source.create!(owner, { exchange: 'bybit', label: null, apiKey: KEY, secret: SECRET, readOnly: false });
    await source.create!(owner, { exchange: 'okx', label: null, apiKey: KEY, secret: SECRET, password: 'pass', readOnly: true });
    expect(await source.resolve(owner, 'id1', 'trade')).toEqual({ apiKey: KEY, secret: SECRET });
    expect(await source.resolve(owner, 'id2', 'read')).toEqual({ apiKey: KEY, secret: SECRET, password: 'pass' });
    await expect(source.resolve(owner, 'id2', 'trade')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const get = vi.spyOn(store, 'get');
    await source.resolve(owner, 'id1', 'trade');
    expect(get.mock.calls.filter(([n]) => n === 'account:id1')).toHaveLength(0);
    tick(61_000);
    await expect(source.resolve(owner, 'id1', 'trade', 'okx')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'this account is of bybit' });
    expect(get.mock.calls.filter(([n]) => n === 'account:id1')).toHaveLength(0);
    await source.resolve(owner, 'id1', 'trade');
    expect(get.mock.calls.filter(([n]) => n === 'account:id1')).toHaveLength(1);
    source.forget!('id1');
    await source.resolve(owner, 'id1', 'read');
    expect(get.mock.calls.filter(([n]) => n === 'account:id1')).toHaveLength(2);
  });

  it('removes an account with its keys; another owner or an SSO sign-in sees nothing', async () => {
    const { source, store } = make();
    await source.create!(owner, { exchange: 'binance', label: 'a', apiKey: KEY, secret: SECRET, readOnly: false });
    expect(await source.list({ kind: 'local', userId: 'u2' })).toEqual([]);
    expect(await source.list({ kind: 'sso', ssoUserId: 's1' })).toEqual([]);
    await expect(source.resolve({ kind: 'sso', ssoUserId: 's1' }, 'id1', 'read')).rejects.toBeInstanceOf(KeyError);
    await expect(source.resolve({ kind: 'local', userId: 'u2' }, 'id1', 'read')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await source.remove!(owner, 'id1');
    expect(store.items.has('account:id1')).toBe(false);
    expect(store.items.has('accounts:u1')).toBe(false);
    expect(await source.list(owner)).toEqual([]);
    await expect(source.resolve(owner, 'id1', 'read')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('edits the name, the access and the keys, and trades with the new keys at once', async () => {
    const { source, store } = make();
    await source.create!(owner, { exchange: 'okx', label: 'a', apiKey: KEY, secret: SECRET, password: 'pass', subAccount: ' sub1 ', readOnly: true });
    await expect(source.resolve(owner, 'id1', 'trade')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await source.update!(owner, 'id1', { label: ' desk ', readOnly: false })).toMatchObject({ id: 'keychain:id1', label: 'desk', read_only: false });
    expect(await source.resolve(owner, 'id1', 'trade')).toEqual({ apiKey: KEY, secret: SECRET, password: 'pass', subAccount: 'sub1' });
    // New keys keep the passphrase and sub-account unless they are changed as well.
    await source.update!(owner, 'id1', { keys: { apiKey: ' new-key ', secret: ' new-secret ' } });
    expect(await source.resolve(owner, 'id1', 'trade')).toEqual({ apiKey: 'new-key', secret: 'new-secret', password: 'pass', subAccount: 'sub1' });
    await source.update!(owner, 'id1', { subAccount: 'sub2' });
    expect(await source.resolve(owner, 'id1', 'trade')).toEqual({ apiKey: 'new-key', secret: 'new-secret', password: 'pass', subAccount: 'sub2' });
    await source.update!(owner, 'id1', { password: '', subAccount: '' });
    expect(await source.resolve(owner, 'id1', 'trade')).toEqual({ apiKey: 'new-key', secret: 'new-secret' });
    expect((await source.list(owner)).map((a) => [a.label, a.read_only])).toEqual([['desk', false]]);
    expect(store.items.get('accounts:u1')).not.toContain('new-secret');
    await expect(source.update!(owner, 'nope', { label: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(source.update!({ kind: 'local', userId: 'u2' }, 'id1', { label: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(source.update!(owner, 'id1', { readKey: null })).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
  });

  it('says whether a sub-account is stored, never its name', async () => {
    const { source, store } = make();
    const has = async () => (await source.list(owner)).map((a) => a.has_sub_account);
    expect((await source.create!(owner, { exchange: 'cex', label: 'a', apiKey: KEY, secret: SECRET, readOnly: true })).has_sub_account).toBe(false);
    // The keys may hold a name the list does not know of, so the list never says there is none.
    expect(await has()).toEqual([undefined]);
    const named = await source.update!(owner, 'id1', { subAccount: 'desk-7' });
    expect(named.has_sub_account).toBe(true);
    expect(JSON.stringify([named, await source.list(owner)])).not.toContain('desk-7');
    expect(store.items.get('accounts:u1')).not.toContain('desk-7');
    // Edits of something else leave it as it is.
    expect((await source.update!(owner, 'id1', { label: 'b' })).has_sub_account).toBe(true);
    expect((await source.update!(owner, 'id1', { keys: { apiKey: 'new-key', secret: 'new-secret' } })).has_sub_account).toBe(true);
    expect((await source.update!(owner, 'id1', { subAccount: '' })).has_sub_account).toBe(false);
    expect(await has()).toEqual([undefined]);

    // An entry from before this was kept: unknown until its keys are saved again.
    const [entry] = JSON.parse(store.items.get('accounts:u1')!) as Record<string, unknown>[];
    delete entry!.has_sub_account;
    store.items.set('accounts:u1', JSON.stringify([entry]));
    expect(await has()).toEqual([undefined]);
    expect('has_sub_account' in (await source.update!(owner, 'id1', { label: 'c' }))).toBe(false);
    expect((await source.update!(owner, 'id1', { password: 'p' })).has_sub_account).toBe(false);
  });

  it('never says that no sub-account is stored when an edit broke off between the keys and the list', async () => {
    const store = fakeStore();
    const { source } = make(store);
    await source.create!(owner, { exchange: 'cex', label: 'a', apiKey: KEY, secret: SECRET, readOnly: false });
    // The keys go in; then neither the list nor the old keys can be written.
    let writes = 0;
    const set = vi.spyOn(store, 'set').mockImplementation(async (n, v) => {
      if (++writes > 1) throw new Error('keychain busy');
      store.items.set(n, v);
    });
    await expect(source.update!(owner, 'id1', { subAccount: 'desk-7' })).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
    set.mockRestore();
    expect((await source.resolve(owner, 'id1', 'trade')).subAccount).toBe('desk-7');
    expect((await source.list(owner))[0]!.has_sub_account).toBeUndefined();
    expect((await source.update!(owner, 'id1', { label: 'b' })).has_sub_account).toBeUndefined();
    // Any edit that opens the keys finds the name.
    expect((await source.update!(owner, 'id1', { password: 'p' })).has_sub_account).toBe(true);
    expect((await source.list(owner))[0]!.has_sub_account).toBe(true);
  });

  it('reports sandbox: true only for mk_live_ keys without storing key material in the index (#505)', async () => {
    const { source, store } = make();
    const sandboxKey = 'mk_live_keychain_secret_0001';
    const live = await source.create!(owner, { exchange: 'binance', label: 'Live', apiKey: KEY, secret: SECRET, readOnly: false });
    expect(live.sandbox).toBeUndefined();
    const sandbox = await source.create!(owner, { exchange: 'binance', label: 'Virtual', apiKey: ` ${sandboxKey} `, secret: sandboxKey, readOnly: false });
    expect(sandbox.sandbox).toBe(true);
    expect((await source.list(owner)).map((a) => [a.id, a.sandbox])).toEqual([
      [live.id, undefined],
      [sandbox.id, true],
    ]);
    expect(JSON.stringify([sandbox, await source.list(owner)])).not.toContain(sandboxKey);
    expect(store.items.get('accounts:u1')).not.toContain(sandboxKey);

    // Label edit preserves sandbox; replacing keys updates it immediately.
    expect((await source.update!(owner, 'id2', { label: 'Desk' })).sandbox).toBe(true);
    expect((await source.update!(owner, 'id2', { keys: { apiKey: KEY, secret: SECRET } })).sandbox).toBeUndefined();
    expect((await source.list(owner)).find((a) => a.id === 'keychain:id2')?.sandbox).toBeUndefined();
    expect((await source.update!(owner, 'id2', { keys: { apiKey: sandboxKey, secret: sandboxKey } })).sandbox).toBe(true);
    expect((await source.list(owner)).find((a) => a.id === 'keychain:id2')?.sandbox).toBe(true);

    // An older index entry without sandbox is repaired when its keys are opened.
    const entries = JSON.parse(store.items.get('accounts:u1')!) as Record<string, unknown>[];
    delete entries[1]!.sandbox;
    store.items.set('accounts:u1', JSON.stringify(entries));
    expect((await source.update!(owner, 'id2', { password: 'p' })).sandbox).toBe(true);
    expect((await source.list(owner)).find((a) => a.id === 'keychain:id2')?.sandbox).toBe(true);
  });

  it('an edit that fails half way leaves the old keys, and a read that began before it caches nothing', async () => {
    const store = fakeStore();
    const { source } = make(store);
    await source.create!(owner, { exchange: 'binance', label: 'a', apiKey: KEY, secret: SECRET, readOnly: false });
    const set = vi.spyOn(store, 'set').mockImplementation(async (n, v) => {
      if (n.startsWith('accounts:')) throw new Error('keychain busy');
      store.items.set(n, v);
    });
    await expect(source.update!(owner, 'id1', { label: 'b', keys: { apiKey: 'new-key', secret: 'new-secret' } })).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', message: expect.not.stringContaining('busy') });
    set.mockRestore();
    expect(await source.resolve(owner, 'id1', 'trade')).toEqual({ apiKey: KEY, secret: SECRET });
    source.clearCache();
    let release = () => {};
    const get = vi.spyOn(store, 'get').mockImplementation(async (n) => {
      const v = store.items.get(n) ?? null;
      if (n === 'account:id1') await new Promise<void>((r) => (release = r));
      return v;
    });
    const early = source.resolve(owner, 'id1', 'read');
    await vi.waitFor(() => expect(get).toHaveBeenCalledWith('account:id1'));
    const releaseEarly = release;
    const editing = source.update!(owner, 'id1', { keys: { apiKey: 'new-key', secret: 'new-secret' } });
    await vi.waitFor(() => expect(release).not.toBe(releaseEarly));
    release();
    await editing;
    releaseEarly();
    expect((await early).apiKey).toBe(KEY);
    get.mockRestore();
    expect((await source.resolve(owner, 'id1', 'read')).apiKey).toBe('new-key');
  });

  it('refuses bad input and a missing keychain without echoing the keys', async () => {
    const { source } = make();
    const errors: string[] = [];
    for (const bad of [
      { exchange: 'Bin ance!', label: null, apiKey: KEY, secret: SECRET, readOnly: false },
      { exchange: 'binance', label: null, apiKey: '  ', secret: SECRET, readOnly: false },
    ]) {
      await source.create!(owner, bad).catch((e: Error) => errors.push(e.message));
    }
    expect(errors).toHaveLength(2);
    expect(errors.join(' ')).not.toContain(SECRET);
    const none = createKeychainSource(() => null);
    expect(none.accepts(owner)).toBe(false);
    await expect(none.create!(owner, { exchange: 'binance', label: null, apiKey: KEY, secret: SECRET, readOnly: false })).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
  });

  it('adds accounts one after another, so none is lost', async () => {
    const { source } = make();
    await Promise.all([1, 2, 3].map((i) => source.create!(owner, { exchange: 'binance', label: String(i), apiKey: KEY, secret: SECRET, readOnly: false })));
    expect((await source.list(owner)).map((a) => a.label).sort()).toEqual(['1', '2', '3']);
  });

  it('drops expired keys from memory on the next read, and rolls back or retries failed writes', async () => {
    const store = fakeStore();
    const { source, tick } = make(store);
    await source.create!(owner, { exchange: 'binance', label: 'a', apiKey: KEY, secret: SECRET, readOnly: false });
    await source.create!(owner, { exchange: 'bybit', label: 'b', apiKey: KEY, secret: SECRET, readOnly: false });
    await source.resolve(owner, 'id1', 'read');
    tick(61_000);
    const get = vi.spyOn(store, 'get');
    await source.resolve(owner, 'id2', 'read');
    // id1's expired keys were swept: its next read goes to the keychain again.
    await source.resolve(owner, 'id1', 'read');
    expect(get.mock.calls.filter(([n]) => n === 'account:id1')).toHaveLength(1);
    // An index write that fails takes the new keys with it.
    const set = vi.spyOn(store, 'set').mockImplementation(async (n, v) => {
      if (n.startsWith('accounts:')) throw new Error('keychain busy');
      store.items.set(n, v);
    });
    await expect(source.create!(owner, { exchange: 'okx', label: null, apiKey: KEY, secret: SECRET, readOnly: false })).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', message: expect.not.stringContaining('busy') });
    expect(store.items.has('account:id3')).toBe(false);
    set.mockRestore();
    // A failed key delete leaves the account listed, so a second remove finishes it.
    const del = vi.spyOn(store, 'delete').mockRejectedValueOnce(new Error('locked'));
    await expect(source.remove!(owner, 'id1')).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
    expect((await source.list(owner)).map((a) => a.id)).toContain('keychain:id1');
    del.mockRestore();
    await source.remove!(owner, 'id1');
    expect(store.items.has('account:id1')).toBe(false);
    expect((await source.list(owner)).map((a) => a.id)).toEqual(['keychain:id2']);
  });
});

describe('the store of a local server in demo mode', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setKeychainStoreForTests(undefined);
  });

  it('is memory, never the keychain, and says so', async () => {
    vi.stubEnv('PROFITMAKER_MODE', 'local');
    vi.stubEnv('PROFITMAKER_DEMO', '1');
    setKeychainStoreForTests(undefined);
    expect(localKeychainStore()?.label).toBe("This server's memory (demo mode)");
    expect(keychainSource.label).toBe("This server's memory (demo mode)");
    const made = await keychainSource.create!(owner, { exchange: 'binance', label: 'paper', apiKey: KEY, secret: SECRET, readOnly: false });
    expect((await keychainSource.list(owner)).map((a) => a.id)).toEqual([made.id]);
    // Another run of the server starts with none.
    setKeychainStoreForTests(undefined);
    expect(await keychainSource.list(owner)).toEqual([]);
  });

  it('is absent on a cloud server, demo or not', () => {
    vi.stubEnv('PROFITMAKER_MODE', '');
    vi.stubEnv('PROFITMAKER_DEMO', '1');
    setKeychainStoreForTests(undefined);
    expect(localKeychainStore()).toBeNull();
  });

  it('keeps, replaces and drops items', async () => {
    const store = memorySecretStore();
    expect(await store.get('a')).toBeNull();
    await store.set('a', '1');
    await store.set('a', '2');
    expect(await store.get('a')).toBe('2');
    expect(await store.delete('a')).toBe(true);
    expect(await store.delete('a')).toBe(false);
  });
});
