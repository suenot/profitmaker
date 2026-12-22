/**
 * The key this server seals user secrets with before it writes them to its
 * database (userSecrets.ts):
 *
 *   USER_SECRETS_KEY  32 random bytes, hex or base64 (openssl rand -hex 32)
 *
 * Without it nothing secret is written to the database: outside a local install
 * user secrets then stay in the memory of the process until it stops. A value
 * that is not such a key stops the start, and the message never repeats it.
 */
type Env = Record<string, string | undefined>;

export function userSecretsKey(env: Env = process.env): Buffer | null {
  const raw = env.USER_SECRETS_KEY?.trim();
  if (!raw) return null;
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(raw)) return Buffer.from(raw, 'base64');
  throw new Error('USER_SECRETS_KEY must be 32 random bytes in hex or base64, for example from: openssl rand -hex 32');
}
