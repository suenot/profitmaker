import { beforeEach, describe, expect, it } from 'vitest';
import { KeybookRefused, type Keybook, type KeybookEntry } from './keybookClient';
import { createKeybookSource, HOLD_MS, KEEP_IDLE_MS, KEEP_MAX_MS } from './keybookSource';
import type { KeyOwner } from './types';

const me: KeyOwner = { kind: 'local', userId: 'u1' };
const agent: KeyOwner = { kind: 'local', userId: 'u1', agent: true };
const MIN = 60_000;

const entry = (e: Partial<KeybookEntry>): KeybookEntry => ({ id: 'e1', name: 'Main', folder: 'profitmaker/binance', username: 'paper-key', hasPassword: true, hasNotes: false, ...e });

let entries: KeybookEntry[];
let asked: string[];
let lists: number;
let now: number;
/** What the person does with the next question. */
let answer: (field: 'password' | 'notes') => Promise<string>;
let locked: Error | null;
const keybook: Keybook = {
  find: async () => {
    lists += 1;
    if (locked) throw locked;
    return entries;
  },
  secret: async (id, field, reason) => {
    asked.push(`${id} ${field}: ${reason}`);
    return answer(field);
  },
};
const source = (folder = 'profitmaker') =>
  createKeybookSource({ keybook, folder, userId: 'u1', needsPassphrase: (e) => e === 'okx', needsSubAccount: (e) => e === 'cex', now: () => now });
const refuse = () => Promise.reject(new KeybookRefused('no'));

beforeEach(() => {
  entries = [entry({})];
  asked = [];
  lists = 0;
  now = 1_000_000;
  locked = null;
  answer = async (field) => (field === 'notes' ? 'Main desk\nPassphrase: paper phrase \n' : 'paper-secret');
});

describe('accounts in KeyBook', () => {
  it('are the entries of <folder>/<exchange>, and of its read-only folder', async () => {
    entries = [
      entry({}),
      entry({ id: 'e2', name: 'Watch', folder: 'Profitmaker/OKX/Read-only' }),
      entry({ id: 'x1', folder: 'profitmaker' }),
      entry({ id: 'x2', folder: 'profitmaker-old/binance' }),
      entry({ id: 'x3', folder: 'profitmaker/binance/archive' }),
      entry({ id: 'x4', folder: 'profitmaker/binance/read-only/2024' }),
      entry({ id: 'x5', folder: 'sites', name: 'profitmaker/binance' }),
    ];
    const list = await source().list(me);
    expect(list.map((a) => [a.id, a.exchange, a.label, a.read_only, a.source])).toEqual([
      ['keybook:e1', 'binance', 'Main', false, 'keybook'],
      ['keybook:e2', 'okx', 'Watch', true, 'keybook'],
    ]);
    expect(JSON.stringify(list)).not.toContain('paper-key');
    expect(asked).toEqual([]);
  });

  it('report sandbox: true only for mk_live_ entries without asking for secrets (#505)', async () => {
    const sandboxKey = 'mk_live_keybook_secret_0001';
    entries = [entry({ id: 'e1', username: 'paper-key' }), entry({ id: 'e2', name: 'Virtual', username: ` ${sandboxKey} ` })];
    const list = await source().list(me);
    expect(list.map((a) => [a.id, a.sandbox])).toEqual([
      ['keybook:e1', undefined],
      ['keybook:e2', true],
    ]);
    expect(JSON.stringify(list)).not.toContain(sandboxKey);
    expect(asked).toEqual([]);
  });

  it('belong to the owner of the install only', async () => {
    const s = source();
    for (const other of [{ kind: 'local', userId: 'u2' }, { kind: 'sso', ssoUserId: 'u1' }] as KeyOwner[]) {
      expect(s.accepts(other)).toBe(false);
      expect(await s.list(other)).toEqual([]);
      await expect(s.resolve(other, 'e1', 'read')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect([lists, asked]).toEqual([0, []]);
  });

  it('are for their own exchange only: a request to another one puts no question on the screen', async () => {
    const s = source();
    const refusal = { code: 'BAD_REQUEST', message: 'this account is of binance' };
    await expect(s.resolve(me, 'e1', 'read', 'okx')).rejects.toMatchObject(refusal);
    expect(asked).toEqual([]);
    await s.resolve(me, 'e1', 'read', 'binance');
    expect(asked).toHaveLength(1);
    // Also while the keys are at hand.
    await expect(s.resolve(me, 'e1', 'read', 'okx')).rejects.toMatchObject(refusal);
    await s.resolve(me, 'e1', 'read', 'binanceusdm');
    expect(asked).toHaveLength(1);
  });

  it('stay listed when the vault is locked later; one that was never opened says so', async () => {
    const s = source();
    locked = new KeybookRefused('closed');
    await expect(s.list(me)).rejects.toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('locked') });
    await expect(s.list(me)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(lists).toBe(1);
    // "Try again" a little later asks at once; a read of the page waits longer, an order does not wait.
    now += 10_000;
    await expect(s.list(me)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    now += 10_000;
    await expect(s.resolve(me, 'e1', 'read')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(lists).toBe(2);
    await expect(s.resolve(me, 'e1', 'trade')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(lists).toBe(3);
    now += MIN;
    locked = null;
    expect(await s.list(me)).toHaveLength(1);
    now += MIN;
    locked = new Error('gone');
    expect(await s.list(me)).toHaveLength(1);
    expect(lists).toBe(5);
  });
});

describe('keys from KeyBook', () => {
  it('are asked for once to read and once more to trade, with a reason that says which', async () => {
    const s = source();
    expect(await s.resolve(me, 'e1', 'read')).toEqual({ apiKey: 'paper-key', secret: 'paper-secret' });
    await s.resolve(me, 'e1', 'read');
    await s.resolve(me, 'e1', 'trade');
    await s.resolve(me, 'e1', 'trade');
    await s.resolve(me, 'e1', 'read');
    expect(asked).toEqual(['e1 password: read balances and orders on binance, Main', 'e1 password: trade on binance, Main']);
  });

  it('say when an agent asks', async () => {
    await source().resolve(agent, 'e1', 'read');
    expect(asked).toEqual(['e1 password: read balances and orders on binance, Main (asked by the agent)']);
  });

  it('come with the passphrase from the notes where the exchange has one', async () => {
    entries = [entry({ folder: 'profitmaker/okx', hasNotes: true })];
    expect(await source().resolve(me, 'e1', 'trade')).toEqual({ apiKey: 'paper-key', secret: 'paper-secret', password: 'paper phrase' });
    expect(asked).toHaveLength(2);
    entries = [entry({ folder: 'profitmaker/okx' })];
    await expect(source().resolve(me, 'e1', 'trade')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('passphrase: ...') });
  });

  it('keep the passphrase value on the same note line', async () => {
    entries = [entry({ folder: 'profitmaker/okx', hasNotes: true })];
    answer = async (field) => (field === 'notes' ? 'passphrase:\nSub-account: main' : 'paper-secret');
    await expect(source().resolve(me, 'e1', 'trade')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('passphrase: ...') });
    answer = async (field) => (field === 'notes' ? 'passphrase: paper phrase\nSub-account: main' : 'paper-secret');
    expect(await source().resolve(me, 'e1', 'trade')).toEqual({ apiKey: 'paper-key', secret: 'paper-secret', password: 'paper phrase' });
  });

  it('come with the sub-account from the notes where the exchange needs one', async () => {
    entries = [entry({ folder: 'profitmaker/cex', hasNotes: true })];
    answer = async (field) => (field === 'notes' ? 'Sub-account: desk-1 \n' : 'paper-secret');
    expect(await source().resolve(me, 'e1', 'trade')).toEqual({ apiKey: 'paper-key', secret: 'paper-secret', subAccount: 'desk-1' });
    entries = [entry({ folder: 'profitmaker/cex', hasNotes: false })];
    // Reads work without a sub-account; trading refuses before leaving the server.
    expect(await source().resolve(me, 'e1', 'read')).toEqual({ apiKey: 'paper-key', secret: 'paper-secret' });
    await expect(source().resolve(me, 'e1', 'trade')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('sub-account: ...') });
  });

  it('keep the sub-account value on the same note line', async () => {
    entries = [entry({ folder: 'profitmaker/cex', hasNotes: true })];
    answer = async (field) => (field === 'notes' ? 'Sub-account:\nComment: test' : 'paper-secret');
    await expect(source().resolve(me, 'e1', 'trade')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('sub-account: ...') });
    answer = async (field) => (field === 'notes' ? 'Sub-account: desk-1\nComment: test' : 'paper-secret');
    expect(await source().resolve(me, 'e1', 'trade')).toEqual({ apiKey: 'paper-key', secret: 'paper-secret', subAccount: 'desk-1' });
  });

  it('keep reads working after a cold trade rejects for a missing sub-account', async () => {
    entries = [entry({ folder: 'profitmaker/cex', hasNotes: false })];
    const s = source();
    await expect(s.resolve(me, 'e1', 'trade')).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('sub-account: ...') });
    expect(await s.resolve(me, 'e1', 'read')).toEqual({ apiKey: 'paper-key', secret: 'paper-secret' });
  });

  it('keep a concurrent read working when a cold trade rejects for a missing sub-account', async () => {
    entries = [entry({ folder: 'profitmaker/cex', hasNotes: false })];
    const s = source();
    let give!: (v: string) => void;
    answer = () => new Promise((r) => (give = r));
    const trade = s.resolve(me, 'e1', 'trade');
    const read = s.resolve(me, 'e1', 'read');
    await new Promise((r) => setTimeout(r));
    give('paper-secret');
    const [tradeRes, readRes] = await Promise.allSettled([trade, read]);
    expect(tradeRes.status).toBe('rejected');
    expect(tradeRes.status === 'rejected' && tradeRes.reason).toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('sub-account: ...') });
    expect(readRes).toEqual({ status: 'fulfilled', value: { apiKey: 'paper-key', secret: 'paper-secret' } });
    expect(asked).toHaveLength(1);
  });

  it('put one question on the screen, however many requests wait for it', async () => {
    const s = source();
    let give!: (v: string) => void;
    answer = () => new Promise((r) => (give = r));
    const waiting = Promise.all([s.resolve(me, 'e1', 'trade'), s.resolve(me, 'e1', 'read'), s.resolve(me, 'e1', 'trade')]);
    await new Promise((r) => setTimeout(r));
    give('paper-secret');
    expect((await waiting).map((k) => k.secret)).toEqual(['paper-secret', 'paper-secret', 'paper-secret']);
    expect(asked).toHaveLength(1);
  });

  it('are not asked for again by reads for a while after a no; an order asks', async () => {
    const s = source();
    answer = refuse;
    await expect(s.resolve(me, 'e1', 'read')).rejects.toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('not confirmed') });
    now += HOLD_MS - 1;
    await expect(s.resolve(me, 'e1', 'read')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(asked).toHaveLength(1);
    await expect(s.resolve(me, 'e1', 'trade')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(asked).toHaveLength(2);
    now += HOLD_MS;
    answer = async () => 'paper-secret';
    await s.resolve(me, 'e1', 'read');
    expect(asked).toHaveLength(3);
  });

  it('are asked for again after a pause, after a working day, and when the entry has another key', async () => {
    const s = source();
    await s.resolve(me, 'e1', 'trade');
    now += KEEP_IDLE_MS;
    await s.resolve(me, 'e1', 'read');
    expect(asked).toHaveLength(2);
    for (const until = now + KEEP_MAX_MS; now < until; now += 5 * MIN) await s.resolve(me, 'e1', 'read');
    expect(asked).toHaveLength(2);
    await s.resolve(me, 'e1', 'read');
    expect(asked).toHaveLength(3);
    entries = [entry({ username: 'paper-key-2' })];
    now += MIN;
    await s.list(me);
    expect((await s.resolve(me, 'e1', 'read')).apiKey).toBe('paper-key-2');
    expect(asked).toHaveLength(4);
  });

  it('leave a vault that was locked since alone while they are in hand', async () => {
    const s = source();
    await s.resolve(me, 'e1', 'trade');
    locked = new KeybookRefused('closed');
    for (let i = 0; i < 8; i += 1) {
      now += 10 * MIN;
      await s.resolve(me, 'e1', 'read');
    }
    expect([lists, asked.length]).toEqual([1, 1]);
  });

  it('refused by the exchange are dropped without a question on every read', async () => {
    const s = source();
    await s.resolve(me, 'e1', 'read');
    s.forget!('e1');
    await expect(s.resolve(me, 'e1', 'read')).rejects.toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('exchange refused') });
    expect(asked).toHaveLength(1);
    await s.resolve(me, 'e1', 'trade');
    expect(asked).toHaveLength(2);
  });

  it('are not asked for when they could not be used', async () => {
    entries = [entry({ folder: 'profitmaker/binance/read-only' }), entry({ id: 'e2', username: '' }), entry({ id: 'e3', hasPassword: false })];
    const s = source();
    await expect(s.resolve(me, 'e1', 'trade')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const id of ['e2', 'e3']) await expect(s.resolve(me, id, 'read')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(s.resolve(me, 'nope', 'read')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(asked).toEqual([]);
  });
});
