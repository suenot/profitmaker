import { hash, verify } from '@node-rs/bcrypt';
import { createHash } from 'node:crypto';
import { eq, lt, or } from 'drizzle-orm';
import type { Database, DbExecutor } from '../db';
import { users, sessions } from '../db/schema/index';

const BCRYPT_ROUNDS = 12;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(
  password: string,
  passwordHash: string,
): Promise<boolean> {
  return verify(password, passwordHash);
}

export function generateToken(): string {
  return crypto.randomUUID();
}

/**
 * Session tokens are stored only as their SHA-256 hex digest, so a DB read
 * (dump, backup leak) yields nothing a client can present. The token is a
 * random UUID (122 bits), so a fast unsalted hash is enough here.
 */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Rows that match a presented token. Rows written before hashing was added
 * hold the plaintext UUID; they still match it until they expire (30 days at
 * most, then deleteExpiredSessions removes them). A stored hash is 64 hex
 * chars, never UUID-shaped, so presenting a leaked hash matches nothing.
 */
function tokenMatch(token: string) {
  const hashed = eq(sessions.token, hashSessionToken(token));
  return UUID_RE.test(token) ? or(hashed, eq(sessions.token, token)) : hashed;
}

export async function createSession(
  db: DbExecutor,
  userId: string,
  expiresInDays = 30,
): Promise<string> {
  const token = generateToken();
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + expiresInDays);

  await db.insert(sessions).values({
    userId,
    token: hashSessionToken(token),
    expiresAt,
  });

  return token;
}

export async function validateSession(
  db: Database,
  token: string,
): Promise<{ id: string; email: string; name: string | null } | null> {
  const result = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      userId: users.id,
      email: users.email,
      name: users.name,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(tokenMatch(token))
    .limit(1);

  if (result.length === 0) return null;

  const session = result[0];
  if (session.expiresAt < new Date()) {
    await deleteSession(db, token);
    return null;
  }

  return {
    id: session.userId,
    email: session.email,
    name: session.name,
  };
}

export async function deleteSession(
  db: Database,
  token: string,
): Promise<void> {
  await db.delete(sessions).where(tokenMatch(token));
}

export async function deleteExpiredSessions(
  db: Database,
): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

/**
 * Timer-safe cleanup: never rejects. The hourly sweep fires whether or not the
 * DB is up, and a rejected promise nobody awaits is an unhandledRejection on
 * every tick while it is down (#98). Log one line and try again next hour.
 */
export async function sweepExpiredSessions(
  db: Database,
  log: (...args: unknown[]) => void = console.error,
): Promise<void> {
  try {
    await deleteExpiredSessions(db);
  } catch (err) {
    log('[sessions] expired-session cleanup failed:', err instanceof Error ? err.message : String(err));
  }
}
