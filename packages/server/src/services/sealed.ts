import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Text sealed for a database row: AES-256-GCM, a new nonce for every write,
 * written as `v1.<nonce>.<body and tag>`. The owner and the name of the row are
 * sealed in with it, so a value moved to another row or user does not open.
 */
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1';

const boundTo = (userId: string, name: string) => Buffer.from(`${userId}:${name}`, 'utf8');

export function seal(key: Buffer, userId: string, name: string, value: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(boundTo(userId, name));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}.${iv.toString('base64url')}.${body.toString('base64url')}`;
}

/** The value, or null when this key does not open it. */
export function open(key: Buffer, userId: string, name: string, sealed: string): string | null {
  const [version, iv, body, rest] = sealed.split('.');
  if (version !== VERSION || !iv || !body || rest !== undefined) return null;
  const bytes = Buffer.from(body, 'base64url');
  if (bytes.length <= TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: TAG_BYTES });
    decipher.setAAD(boundTo(userId, name));
    decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(0, -TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** A 32-byte key from a setting (hex or base64); null when it is not set. The message of a wrong one never repeats it. */
export function sealingKey(name: string, value: string | undefined): Buffer | null {
  const raw = value?.trim();
  if (!raw) return null;
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(raw)) return Buffer.from(raw, 'base64');
  throw new Error(`${name} must be 32 random bytes in hex or base64, for example from: openssl rand -hex 32`);
}
