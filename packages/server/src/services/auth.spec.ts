import { beforeEach, describe, expect, it, vi } from 'vitest';

// Evaluate drizzle conditions against plain rows: eq/or/lt become inspectable
// objects, and the fake DB below applies them.
vi.mock('drizzle-orm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  eq: (col: { name: string }, value: unknown) => ({ op: 'eq', col: col.name, value }),
  lt: (col: { name: string }, value: unknown) => ({ op: 'lt', col: col.name, value }),
  or: (...args: unknown[]) => ({ op: 'or', args }),
}));

const { createSession, validateSession, deleteSession, hashSessionToken } = await import('./auth');

type Cond = { op: 'eq' | 'lt'; col: string; value: unknown } | { op: 'or'; args: Cond[] };
type Row = { id: string; user_id: string; token: string; expires_at: Date };

let rows: Row[] = [];
const matches = (row: Row, c: Cond): boolean => {
  if (c.op === 'or') return c.args.some((a) => matches(row, a));
  const v = row[c.col as keyof Row];
  return c.op === 'eq' ? v === c.value : (v as Date) < (c.value as Date);
};

const db = {
  insert: () => ({
    values: async (v: { userId: string; token: string; expiresAt: Date }) => {
      rows.push({ id: `s${rows.length + 1}`, user_id: v.userId, token: v.token, expires_at: v.expiresAt });
    },
  }),
  select: () => ({
    from: () => ({
      innerJoin: () => ({
        where: (c: Cond) => ({
          limit: async () =>
            rows
              .filter((r) => matches(r, c))
              .map((r) => ({ sessionId: r.id, expiresAt: r.expires_at, userId: r.user_id, email: 'a@b.c', name: null })),
        }),
      }),
    }),
  }),
  delete: () => ({
    where: async (c: Cond) => {
      rows = rows.filter((r) => !matches(r, c));
    },
  }),
} as never;

beforeEach(() => {
  rows = [];
});

describe('session tokens at rest', () => {
  it('stores only the SHA-256 of the token and validates the plaintext', async () => {
    const token = await createSession(db, 'u1');
    expect(rows).toHaveLength(1);
    expect(rows[0].token).toBe(hashSessionToken(token));
    expect(rows[0].token).not.toContain(token);
    expect(await validateSession(db, token)).toMatchObject({ id: 'u1' });
  });

  it('rejects the stored hash presented as a token (a DB leak is useless)', async () => {
    await createSession(db, 'u1');
    expect(await validateSession(db, rows[0].token)).toBeNull();
  });

  it('still accepts a legacy plaintext row until it expires', async () => {
    const legacy = crypto.randomUUID();
    rows.push({ id: 'old', user_id: 'u2', token: legacy, expires_at: new Date(Date.now() + 60_000) });
    expect(await validateSession(db, legacy)).toMatchObject({ id: 'u2' });
  });

  it('logout deletes both hashed and legacy rows', async () => {
    const token = await createSession(db, 'u1');
    const legacy = crypto.randomUUID();
    rows.push({ id: 'old', user_id: 'u2', token: legacy, expires_at: new Date(Date.now() + 60_000) });
    await deleteSession(db, token);
    await deleteSession(db, legacy);
    expect(rows).toHaveLength(0);
  });

  it('drops an expired session on validation', async () => {
    const token = await createSession(db, 'u1', -1);
    expect(await validateSession(db, token)).toBeNull();
    expect(rows).toHaveLength(0);
  });
});
