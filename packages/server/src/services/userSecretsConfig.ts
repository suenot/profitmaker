import { sealingKey } from './sealed';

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

export const userSecretsKey = (env: Env = process.env): Buffer | null => sealingKey('USER_SECRETS_KEY', env.USER_SECRETS_KEY);
