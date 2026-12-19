import { hash, verify } from '@node-rs/bcrypt';
import { createHash } from 'node:crypto';
import { repos as defaultRepos, type Repositories } from '../db';

const BCRYPT_ROUNDS = 12;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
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
 * Stored tokens that match a presented token. Rows written before hashing was
 * added hold the plaintext UUID; they still match it until they expire (30
 * days at most, then deleteExpiredSessions removes them). A stored hash is 64
 * hex chars, never UUID-shaped, so presenting a leaked hash matches nothing.
 */
export function storedTokens(token: string): string[] {
  const hashed = hashSessionToken(token);
  return UUID_RE.test(token) ? [hashed, token] : [hashed];
}

/** Expiry of a session created now. */
export function sessionExpiry(expiresInDays = 30): Date {
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + expiresInDays);
  return expiresAt;
}

export async function createSession(userId: string, expiresInDays = 30, repos: Repositories = defaultRepos): Promise<string> {
  const token = generateToken();
  await repos.sessions.create(userId, hashSessionToken(token), sessionExpiry(expiresInDays));
  return token;
}

export async function validateSession(
  token: string,
  repos: Repositories = defaultRepos,
): Promise<{ id: string; email: string; name: string | null } | null> {
  const session = await repos.sessions.find(storedTokens(token));
  if (!session) return null;
  if (session.expiresAt < new Date()) {
    await deleteSession(token, repos);
    return null;
  }
  return { id: session.id, email: session.email, name: session.name };
}

export async function deleteSession(token: string, repos: Repositories = defaultRepos): Promise<void> {
  await repos.sessions.deleteByTokens(storedTokens(token));
}

export async function deleteExpiredSessions(repos: Repositories = defaultRepos): Promise<void> {
  await repos.sessions.deleteExpired(new Date());
}

/**
 * Timer-safe cleanup: never rejects. The hourly sweep fires whether or not the
 * DB is up, and a rejected promise nobody awaits is an unhandledRejection on
 * every tick while it is down (#98). Log one line and try again next hour.
 */
export async function sweepExpiredSessions(
  repos: Repositories = defaultRepos,
  log: (...args: unknown[]) => void = console.error,
): Promise<void> {
  try {
    await deleteExpiredSessions(repos);
  } catch (err) {
    log('[sessions] expired-session cleanup failed:', err instanceof Error ? err.message : String(err));
  }
}
