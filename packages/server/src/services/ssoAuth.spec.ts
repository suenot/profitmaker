import { SignJWT, exportJWK, generateKeyPair, type JWTPayload } from 'jose';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** A signed-in request at the accounts service's own keys, which this spec serves. */

vi.mock('../db', () => ({ repos: {} }));

const { privateKey, publicKey } = await generateKeyPair('RS256');
const other = await generateKeyPair('RS256');
const CLAIMS = { email: 'u1@example.com', username: 'u1', roles: { terminal: 'user' } };
const sign = (claims: JWTPayload = CLAIMS, over: { issuer?: string; key?: typeof privateKey } = {}) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject('u1').setIssuer(over.issuer ?? 'auth.test').setExpirationTime('1h').sign(over.key ?? privateKey);

/** The module as a server started with this environment. */
async function start(env: Record<string, string> = {}) {
  vi.resetModules();
  vi.stubEnv('AUTH_URL', 'https://auth.test');
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  const { verifySsoToken } = await import('./ssoAuth');
  const { heldSignIns } = await import('./heldSignIns');
  return { verifySsoToken, heldSignIns };
}

beforeAll(async () => {
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'content-type': 'application/json' } })));
});
afterEach(() => void vi.unstubAllEnvs());

describe('verifySsoToken', () => {
  it('reads the user from a token of the accounts service', async () => {
    const { verifySsoToken } = await start();
    expect(await verifySsoToken(await sign())).toEqual({ userId: 'u1', email: 'u1@example.com', username: 'u1', roles: { terminal: 'user' } });
    expect(await verifySsoToken(await sign(CLAIMS, { key: other.privateKey }))).toBeNull();
  });

  it('with the issuer check on, takes the host the service names itself by, and its full address', async () => {
    const { verifySsoToken } = await start({ AUTH_VERIFY_ISSUER: '1' });
    expect(await verifySsoToken(await sign())).not.toBeNull();
    expect(await verifySsoToken(await sign(CLAIMS, { issuer: 'https://auth.test' }))).not.toBeNull();
    expect(await verifySsoToken(await sign(CLAIMS, { issuer: 'elsewhere.test' }))).toBeNull();
  });

  it('hands a verified sign-in on to work that waits for one, and no other token', async () => {
    const { verifySsoToken, heldSignIns } = await start({ AUTH_REQUIRED_SERVICE: 'terminal' });
    const release = heldSignIns.hold('u1');
    await verifySsoToken(await sign(CLAIMS, { key: other.privateKey }));
    await verifySsoToken(await sign({ ...CLAIMS, roles: { elsewhere: 'user' } }));
    expect(heldSignIns.token('u1')).toBeUndefined();
    const good = await sign();
    await verifySsoToken(good);
    expect(heldSignIns.token('u1')).toBe(good);
    release();
  });
});
