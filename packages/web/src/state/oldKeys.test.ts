import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteOldKeys, importOldAccounts, readOldAccounts, tidyOldKeys } from './oldKeys';

const OLD = ['user-store', 'encryption-salt', 'encryption-hash'];
const left = () => OLD.filter((k) => localStorage.getItem(k) !== null);

const main = { id: 'a1', exchange: 'Bybit', key: 'KEY-1', privateKey: 'SECRET-1', email: 'main' };
const okx = { id: 'a2', exchange: 'okx', key: 'KEY-2', privateKey: 'SECRET-2', password: 'PASS-2', email: '', notes: 'second' };
const locked = { id: 'a3', exchange: 'binance', key: 'xx', privateKey: 'yy', email: 'old', isEncrypted: true };
const keyless = { id: 'a4', exchange: 'kraken', email: 'none' };

/** The old store as the first client's persisted state wrote it. */
function seed(...users: unknown[][]) {
  localStorage.setItem('user-store', JSON.stringify({ state: { users: users.map((accounts, i) => ({ id: `u${i}`, email: `u${i}`, accounts })), activeUserId: 'u0' }, version: 0 }));
  localStorage.setItem('encryption-salt', 'salt');
  localStorage.setItem('encryption-hash', 'hash');
}

beforeEach(() => localStorage.clear());

describe('readOldAccounts', () => {
  it('names the accounts that hold keys and gives no key', () => {
    seed([main, keyless], [okx, locked]);
    const found = readOldAccounts(localStorage);
    expect(found).toEqual([
      { ref: '0.0', exchange: 'bybit', label: 'main', locked: false },
      { ref: '1.0', exchange: 'okx', label: 'second', locked: false },
      { ref: '1.1', exchange: 'binance', label: 'old', locked: true },
    ]);
    expect(JSON.stringify(found)).not.toMatch(/KEY|SECRET|PASS/);
  });

  it('reads a store without the state wrapper', () => {
    localStorage.setItem('user-store', JSON.stringify({ users: [{ accounts: [main] }] }));
    expect(readOldAccounts(localStorage)).toHaveLength(1);
  });

  it.each(['', 'not json', 'null', '[]', '{"state":{"users":{}}}', '{"state":{"users":[null,{"accounts":[1]}]}}'])('finds nothing in %j', (raw) => {
    localStorage.setItem('user-store', raw);
    expect(readOldAccounts(localStorage)).toEqual([]);
  });
});

describe('tidyOldKeys', () => {
  it('deletes the three entries when no account has keys', () => {
    seed([keyless]);
    expect(tidyOldKeys(localStorage)).toBe(false);
    expect(left()).toEqual([]);
  });

  it('keeps everything while an account has keys', () => {
    seed([keyless, main]);
    expect(tidyOldKeys(localStorage)).toBe(true);
    expect(left()).toEqual(OLD);
  });
});

describe('importOldAccounts', () => {
  const run = (create: (input: { exchange: string }) => Promise<unknown>, current = () => true) => importOldAccounts({ storage: localStorage, create, current });

  it('imports every account and leaves none of the three entries', async () => {
    seed([main], [okx]);
    const create = vi.fn(async () => undefined);
    expect(await run(create)).toEqual({ imported: 2, failed: new Map() });
    expect(create.mock.calls).toEqual([
      [{ exchange: 'bybit', label: 'main', api_key: 'KEY-1', secret: 'SECRET-1' }],
      [{ exchange: 'okx', label: 'second', api_key: 'KEY-2', secret: 'SECRET-2', password: 'PASS-2' }],
    ]);
    expect(left()).toEqual([]);
  });

  it('takes the keys out of the browser only after the server has them', async () => {
    seed([main]);
    await run(async () => {
      expect(localStorage.getItem('user-store')).toContain('SECRET-1');
    });
    expect(left()).toEqual([]);
  });

  it('keeps an account that failed, with its reason, and drops the keys of the others', async () => {
    seed([main, okx]);
    const done = await run(async (i) => {
      if (i.exchange === 'bybit') throw new Error('Unknown exchange');
    });
    expect(done).toEqual({ imported: 1, failed: new Map([['0.0', 'Unknown exchange']]) });
    expect(readOldAccounts(localStorage).map((a) => a.ref)).toEqual(['0.0']);
    expect(localStorage.getItem('user-store')).not.toMatch(/KEY-2|SECRET-2|PASS-2/);
    expect(left()).toEqual(OLD);
  });

  it('stops at a refused sign-in and keeps what was not sent', async () => {
    seed([main, okx]);
    const create = vi.fn(async () => Promise.reject(Object.assign(new Error('Sign in'), { code: 'UNAUTHORIZED' })));
    await expect(run(create)).rejects.toThrow('Sign in');
    expect(create).toHaveBeenCalledTimes(1);
    expect(readOldAccounts(localStorage)).toHaveLength(2);
  });

  it('sends nothing more once the page belongs to somebody else', async () => {
    seed([main, okx]);
    let who = 'a';
    const create = vi.fn(async () => void (who = 'b'));
    expect((await run(create, () => who === 'a')).imported).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(readOldAccounts(localStorage).map((a) => a.exchange)).toEqual(['okx']);
  });

  it('skips an account another tab deleted meanwhile and does not bring the store back', async () => {
    seed([main, okx]);
    const create = vi.fn(async () => deleteOldKeys(localStorage));
    expect((await run(create)).imported).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(left()).toEqual([]);
  });

  it('never sends an account locked with the old master password', async () => {
    seed([locked, main]);
    const create = vi.fn(async () => undefined);
    await run(create);
    expect(create).toHaveBeenCalledTimes(1);
    expect(readOldAccounts(localStorage)).toEqual([{ ref: '0.0', exchange: 'binance', label: 'old', locked: true }]);
  });

  it('cuts a label to what the server takes', async () => {
    seed([{ ...main, email: 'x'.repeat(80) }]);
    const create = vi.fn(async () => undefined);
    await run(create);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ label: 'x'.repeat(64) }));
  });
});
