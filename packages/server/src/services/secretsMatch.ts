import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Length-independent constant-time comparison of two secrets.
 *
 * timingSafeEqual throws on a length mismatch, which would itself leak the
 * secret's length, so both sides are hashed to a fixed 32 bytes first and the
 * comparison is always over equal-length buffers. node:crypto (not
 * Bun.CryptoHasher) so this behaves identically under Bun and under the Node
 * runtime the unit tests use — a security guard must not depend on which
 * runtime it happens to be loaded in.
 */
export function secretsMatch(a: string, b: string): boolean {
  const ah = createHash('sha256').update(a, 'utf8').digest();
  const bh = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ah, bh);
}
