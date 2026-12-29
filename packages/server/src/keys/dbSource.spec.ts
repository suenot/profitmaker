import { describe, expect, it, vi } from 'vitest';
import { createDbSource } from './dbSource';
import { masterKeys } from './masterKeys';
import { rotateCredentials } from './rotate';
import { memoryCredentials, uuids } from './testing';
import type { KeyOwner } from './types';

const KEY = 'DBKEY-0123456789';
const SECRET = 'DBSECRET-abcdefghij';
const PHRASE = 'DBPHRASE-xyz';
const [OLD, NEW] = ['11'.repeat(32), '22'.repeat(32)];
const me: KeyOwner = { kind: 'local', userId: 'u1' };
const other: KeyOwner = { kind: 'local', userId: 'u2' };
const NEW_ACCOUNT = { exchange: ' Binance ', label: ' Main ', apiKey: ` ${KEY} `, secret: SECRET, readOnly: false };

function make(env: Record<string, string> = { KEYS_MASTER_KEY: OLD }) {
  let t = 1_000_000;
  let current = env;
  const store = memoryCredentials();
  const source = createDbSource(store, () => masterKeys(current), async (sso) => (sso === 'sso-1' ? 'u1' : null), { now: () => t, newId: uuids(), ttlMs: 60_000 });
  return { store, source, tick: (ms: number) => (t += ms), set: (next: Record<string, string>) => (current = next) };
}
const local = (id: string) => id.replace(/^db:/, '');

describe('accounts in the database of the server', () => {
  it('keep keys sealed and list metadata only', async () => {
    const { source, store } = make();
    const account = await source.create!(me, { ...NEW_ACCOUNT, password: PHRASE });
    expect(account).toEqual({ id: 'db:00000000-0000-4000-8000-000000000001', exchange: 'binance', label: 'Main', read_only: false, access_level: null, shared: false, source: 'db', has_sub_account: false, created_ts_us: 1_000_000_000 });
    const written = JSON.stringify([...store.rows.values()]);
    const listed = JSON.stringify(await source.list(me));
    for (const value of [KEY, SECRET, PHRASE, OLD]) {
      expect(written).not.toContain(value);
      expect(listed).not.toContain(value);
    }
    expect(await source.resolve(me, local(account.id), 'trade')).toEqual({ apiKey: KEY, secret: SECRET, password: PHRASE });
  });

  it('serve their owner on either sign-in and nobody else', async () => {
    const { source } = make();
    const id = local((await source.create!(me, NEW_ACCOUNT)).id);
    expect(await source.list({ kind: 'sso', ssoUserId: 'sso-1' })).toHaveLength(1);
    expect(await source.resolve({ kind: 'sso', ssoUserId: 'sso-1' }, id, 'read')).toMatchObject({ apiKey: KEY });
    for (const owner of [other, { kind: 'sso', ssoUserId: 'nobody' }] as const) {
      expect(await source.list(owner)).toEqual([]);
      await expect(source.resolve(owner, id, 'read')).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(source.update!(owner, id, { label: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(source.remove!(owner, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });

  it('are for their own exchange only, whatever its spelling and market', async () => {
    const { source } = make();
    const id = local((await source.create!(me, NEW_ACCOUNT)).id);
    for (const want of ['read', 'trade'] as const) {
      await expect(source.resolve(me, id, want, 'bybit')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'this account is of binance' });
      for (const exchange of ['binance', 'Binance', 'binanceusdm']) expect(await source.resolve(me, id, want, exchange)).toMatchObject({ apiKey: KEY });
    }
    // Another person learns nothing about the account.
    await expect(source.resolve(other, id, 'read', 'bybit')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuse trade on a read-only account, also when the row alone was changed', async () => {
    const { source, store } = make();
    const id = local((await source.create!(me, { ...NEW_ACCOUNT, readOnly: true })).id);
    expect(await source.resolve(me, id, 'read')).toMatchObject({ apiKey: KEY });
    await expect(source.resolve(me, id, 'trade')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    source.clearCache();
    store.rows.set(id, { ...store.rows.get(id)!, readOnly: false });
    await expect(source.resolve(me, id, 'trade')).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
  });

  it('do not open when a row was given to another user', async () => {
    const { source, store } = make();
    const id = local((await source.create!(me, NEW_ACCOUNT)).id);
    store.rows.set(id, { ...store.rows.get(id)!, userId: 'u2' });
    await expect(source.resolve(other, id, 'read')).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
  });

  it('keep opened keys for a minute, and not past a change or a removal', async () => {
    const { source, tick, set } = make();
    const id = local((await source.create!(me, NEW_ACCOUNT)).id);
    await source.resolve(me, id, 'trade');
    set({ KEYS_MASTER_KEY: NEW });
    expect(await source.resolve(me, id, 'trade')).toMatchObject({ apiKey: KEY });
    tick(60_001);
    await expect(source.resolve(me, id, 'trade')).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
    set({ KEYS_MASTER_KEY: OLD });
    await source.resolve(me, id, 'trade');
    await source.update!(me, id, { keys: { apiKey: 'DBKEY-second', secret: 'DBSECRET-second' } });
    expect(await source.resolve(me, id, 'trade')).toEqual({ apiKey: 'DBKEY-second', secret: 'DBSECRET-second' });
    await source.remove!(me, id);
    await expect(source.resolve(me, id, 'trade')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await source.list(me)).toEqual([]);
  });

  it('change only what an edit names', async () => {
    const { source } = make();
    const id = local((await source.create!(me, { ...NEW_ACCOUNT, password: PHRASE, subAccount: ' sub1 ' })).id);
    expect(await source.update!(me, id, { label: 'Desk' })).toMatchObject({ label: 'Desk', read_only: false });
    expect(await source.update!(me, id, { readOnly: true })).toMatchObject({ label: 'Desk', read_only: true });
    expect(await source.resolve(me, id, 'read')).toEqual({ apiKey: KEY, secret: SECRET, password: PHRASE, subAccount: 'sub1' });
    await source.update!(me, id, { subAccount: ' sub2 ' });
    expect(await source.resolve(me, id, 'read')).toEqual({ apiKey: KEY, secret: SECRET, password: PHRASE, subAccount: 'sub2' });
    await source.update!(me, id, { password: '', subAccount: '' });
    expect(await source.resolve(me, id, 'read')).toEqual({ apiKey: KEY, secret: SECRET });
    await expect(source.update!(me, id, { readKey: { apiKey: 'a', secret: 'b' } })).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
  });

  it('say whether a sub-account is stored only where the keys are open anyway', async () => {
    const { source } = make();
    expect((await source.create!(me, NEW_ACCOUNT)).has_sub_account).toBe(false);
    const made = await source.create!(me, { ...NEW_ACCOUNT, subAccount: 'desk-7' });
    expect(made.has_sub_account).toBe(true);
    expect(JSON.stringify(made)).not.toContain('desk-7');
    expect((await source.list(me)).some((a) => 'has_sub_account' in a)).toBe(false);
    const id = local(made.id);
    expect('has_sub_account' in (await source.update!(me, id, { label: 'Desk' }))).toBe(false);
    expect((await source.update!(me, id, { password: PHRASE })).has_sub_account).toBe(true);
    expect((await source.update!(me, id, { subAccount: '' })).has_sub_account).toBe(false);
  });

  it('report sandbox: true only for mk_live_ keys without leaking key material (#505)', async () => {
    const { source, set } = make();
    const sandboxKey = 'mk_live_db_secret_0001';
    const live = await source.create!(me, NEW_ACCOUNT);
    expect(live.sandbox).toBeUndefined();
    const sandbox = await source.create!(me, { ...NEW_ACCOUNT, label: 'Virtual', apiKey: ` ${sandboxKey} `, secret: sandboxKey });
    expect(sandbox.sandbox).toBe(true);
    const listed = await source.list(me);
    expect(listed.map((a) => [a.id, a.sandbox])).toEqual([
      [live.id, undefined],
      [sandbox.id, true],
    ]);
    expect(JSON.stringify([sandbox, listed])).not.toContain(sandboxKey);

    const id = local(sandbox.id);
    expect((await source.update!(me, id, { label: 'Renamed' })).sandbox).toBe(true);
    expect((await source.update!(me, id, { keys: { apiKey: KEY, secret: SECRET } })).sandbox).toBeUndefined();
    expect((await source.list(me)).find((a) => a.id === sandbox.id)?.sandbox).toBeUndefined();
    expect((await source.update!(me, id, { keys: { apiKey: sandboxKey, secret: sandboxKey } })).sandbox).toBe(true);
    expect((await source.list(me)).find((a) => a.id === sandbox.id)?.sandbox).toBe(true);

    // A row whose master key changed still lists without throwing and does not claim sandbox.
    set({ KEYS_MASTER_KEY: NEW });
    expect((await source.list(me)).find((a) => a.id === sandbox.id)?.sandbox).toBeUndefined();
  });

  it('say so when an edit lost to another one', async () => {
    const { source, store } = make();
    const id = local((await source.create!(me, NEW_ACCOUNT)).id);
    const get = store.get;
    vi.spyOn(store, 'get').mockImplementation(async (...a) => {
      const row = await get(...a);
      store.rows.set(id, { ...store.rows.get(id)!, sealed: 'changed meanwhile' });
      return row;
    });
    await expect(source.update!(me, id, { label: 'x' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('never ask the database for an id it would refuse', async () => {
    const { source, store } = make();
    const get = vi.spyOn(store, 'get');
    await expect(source.resolve(me, "1' or 1=1", 'read')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(get).not.toHaveBeenCalled();
  });

  it('accept nobody without a master key', async () => {
    const { source } = make({});
    expect(source.accepts(me)).toBe(false);
    expect(source.writable(me)).toBe(false);
    await expect(source.create!(me, NEW_ACCOUNT)).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
    await expect(source.resolve(me, uuids()(), 'read')).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
  });
});

describe('a new master key', () => {
  it('reads rows of the previous one, and seals them again with the current one', async () => {
    const { source, store, set } = make();
    const first = local((await source.create!(me, NEW_ACCOUNT)).id);
    await source.create!(other, { ...NEW_ACCOUNT, password: PHRASE });
    const moving = { KEYS_MASTER_KEY: NEW, KEYS_MASTER_KEY_PREVIOUS: OLD };
    set(moving);
    source.clearCache();
    expect(await source.resolve(me, first, 'trade')).toMatchObject({ apiKey: KEY });

    expect(await rotateCredentials(store, masterKeys(moving)!, () => 5)).toEqual({ moved: 2, unreadable: 0 });
    expect(await rotateCredentials(store, masterKeys(moving)!)).toEqual({ moved: 0, unreadable: 0 });
    set({ KEYS_MASTER_KEY: NEW });
    source.clearCache();
    expect(await source.resolve(me, first, 'trade')).toEqual({ apiKey: KEY, secret: SECRET });
    expect(store.rows.get(first)!.updatedAtUs).toBe(5000);
  });

  it('leaves a row no key opens as it is, and counts it', async () => {
    const { source, store } = make();
    const id = local((await source.create!(me, NEW_ACCOUNT)).id);
    const before = { ...store.rows.get(id)! };
    expect(await rotateCredentials(store, masterKeys({ KEYS_MASTER_KEY: NEW })!)).toEqual({ moved: 0, unreadable: 1 });
    expect(store.rows.get(id)).toEqual(before);
  });

  it('seals an account edited while it runs in its next pass', async () => {
    const { source, store } = make();
    const id = local((await source.create!(me, NEW_ACCOUNT)).id);
    const update = store.update;
    let raced = false;
    vi.spyOn(store, 'update').mockImplementation(async (...a) => {
      if (!raced) {
        raced = true;
        await source.update!(me, id, { keys: { apiKey: 'DBKEY-second', secret: 'DBSECRET-second' } });
        return null;
      }
      return update(...a);
    });
    expect(await rotateCredentials(store, masterKeys({ KEYS_MASTER_KEY: NEW, KEYS_MASTER_KEY_PREVIOUS: OLD })!)).toEqual({ moved: 1, unreadable: 0 });
  });

  it('must be 32 bytes, and its message quotes nothing', () => {
    expect(masterKeys({})).toBeNull();
    expect(masterKeys({ KEYS_MASTER_KEY: NEW, KEYS_MASTER_KEY_PREVIOUS: NEW })!.previous).toBeNull();
    expect(() => masterKeys({ KEYS_MASTER_KEY_PREVIOUS: OLD })).toThrow(/without KEYS_MASTER_KEY/);
    expect(() => masterKeys({ KEYS_MASTER_KEY: 'short-but-secret' })).toThrow(/KEYS_MASTER_KEY/);
    expect(() => masterKeys({ KEYS_MASTER_KEY: 'short-but-secret' })).not.toThrow(/short-but-secret/);
  });
});
