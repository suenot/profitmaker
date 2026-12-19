import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../db';

const { createSession, validateSession, deleteSession, hashSessionToken, sweepExpiredSessions } = await import('./auth');

type Row = { id: string; userId: string; token: string; expiresAt: Date };
let rows: Row[] = [];

/** In-memory sessions repository: the contract the real ones pass in db/repositoryContract.ts. */
const repos = {
  sessions: {
    async create(userId: string, token: string, expiresAt: Date) {
      rows.push({ id: `s${rows.length + 1}`, userId, token, expiresAt });
    },
    async find(tokens: string[]) {
      const row = rows.find((r) => tokens.includes(r.token));
      return row ? { id: row.userId, email: 'a@b.c', name: null, expiresAt: row.expiresAt } : null;
    },
    async deleteByTokens(tokens: string[]) {
      rows = rows.filter((r) => !tokens.includes(r.token));
    },
    async deleteExpired(now: Date) {
      rows = rows.filter((r) => r.expiresAt >= now);
    },
  },
} as unknown as Repositories;

beforeEach(() => {
  rows = [];
});

describe('session tokens at rest', () => {
  it('stores only the SHA-256 of the token and validates the plaintext', async () => {
    const token = await createSession('u1', 30, repos);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token).toBe(hashSessionToken(token));
    expect(rows[0]!.token).not.toContain(token);
    expect(await validateSession(token, repos)).toMatchObject({ id: 'u1' });
  });

  it('rejects the stored hash presented as a token (a DB leak is useless)', async () => {
    await createSession('u1', 30, repos);
    expect(await validateSession(rows[0]!.token, repos)).toBeNull();
  });

  it('still accepts a legacy plaintext row until it expires', async () => {
    const legacy = crypto.randomUUID();
    rows.push({ id: 'old', userId: 'u2', token: legacy, expiresAt: new Date(Date.now() + 60_000) });
    expect(await validateSession(legacy, repos)).toMatchObject({ id: 'u2' });
  });

  it('logout deletes both hashed and legacy rows', async () => {
    const token = await createSession('u1', 30, repos);
    const legacy = crypto.randomUUID();
    rows.push({ id: 'old', userId: 'u2', token: legacy, expiresAt: new Date(Date.now() + 60_000) });
    await deleteSession(token, repos);
    await deleteSession(legacy, repos);
    expect(rows).toHaveLength(0);
  });

  it('drops an expired session on validation', async () => {
    const token = await createSession('u1', -1, repos);
    expect(await validateSession(token, repos)).toBeNull();
    expect(rows).toHaveLength(0);
  });
});

describe('sweepExpiredSessions (#98)', () => {
  it('deletes expired sessions and logs nothing when the DB is up', async () => {
    rows = [
      { id: 's1', userId: 'u1', token: 'a', expiresAt: new Date(Date.now() - 1000) },
      { id: 's2', userId: 'u1', token: 'b', expiresAt: new Date(Date.now() + 60_000) },
    ];
    const log = vi.fn();
    await sweepExpiredSessions(repos, log);
    expect(rows.map((r) => r.id)).toEqual(['s2']);
    expect(log).not.toHaveBeenCalled();
  });

  it('resolves and logs one line when the DB is down, so the hourly timer never leaks a rejection', async () => {
    const down = {
      sessions: {
        deleteExpired: async () => {
          throw new Error('connect ECONNREFUSED');
        },
      },
    } as unknown as Repositories;
    const log = vi.fn();
    await expect(sweepExpiredSessions(down, log)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('[sessions] expired-session cleanup failed:', 'connect ECONNREFUSED');
  });
});
