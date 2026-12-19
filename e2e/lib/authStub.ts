/**
 * A stand-in for auth.marketmaker.cc on loopback. It signs a user in with an
 * RS256 session JWT (its own key pair, published as JWKS), lists invented
 * paper accounts for that user, and answers the server's internal credentials
 * call with dummy keys. Every request is logged for the run report.
 *
 * The browser picks the user with the cookie `pm_e2e_user=<scenario>`: each
 * scenario signs in as its own user, so it starts from an empty server state
 * (the default dashboard) whatever ran before it. Without the cookie it is
 * E2E_USER.
 */

const encoder = new TextEncoder();
const b64url = (data: string | ArrayBuffer) =>
  Buffer.from(typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data)).toString('base64url');

/** The user without a scenario cookie. A uuid, like the ids auth issues. */
export const E2E_USER = {
  id: '00000000-0000-4000-8000-00000000e2e0',
  email: 'e2e@example.test',
  username: 'e2e',
} as const;

/** Paper accounts on the demo provider; the id is the credential id auth would issue. */
export const E2E_ACCOUNTS = [
  {
    id: '00000000-0000-4000-8000-0000000000a1',
    exchange: 'binance',
    label: 'Paper Binance',
    read_only: false,
    has_ro_keys: false,
    owner_user_id: E2E_USER.id,
    access_level: 'trade',
    shared: false,
    created_at: '2026-12-01T00:00:00.000Z',
    api_key_suffix: 'E2E1',
  },
] as const;

const ROLES = { profitmaker: 'user' } as const;
const KID = 'e2e-stub';
const USER_COOKIE = 'pm_e2e_user';
const USER_NAME = /^[a-z0-9-]{1,40}$/;

interface StubUser {
  id: string;
  email: string;
  username: string;
}

/** A stable user per scenario name: the id ends with 12 hex digits of sha256(name). */
async function scenarioUser(name: string): Promise<StubUser> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(name)));
  const hex = Array.from(digest.subarray(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
  return { id: `00000000-0000-4000-8000-${hex}`, email: `e2e+${name}@example.test`, username: `e2e-${name}` };
}

function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export interface AuthStub {
  url: string;
  /** "METHOD /path status", in arrival order. */
  calls: string[];
  stop(): void;
}

function isLoopbackOrigin(origin: string | null): origin is string {
  if (!origin) return false;
  try {
    const { protocol, hostname } = new URL(origin);
    return protocol === 'http:' && (hostname === '127.0.0.1' || hostname === 'localhost');
  } catch {
    return false;
  }
}

export async function startAuthStub(opts: { internalSecret: string }): Promise<AuthStub> {
  const keys = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const publicJwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const jwks = { keys: [{ kty: publicJwk.kty, n: publicJwk.n, e: publicJwk.e, kid: KID, alg: 'RS256', use: 'sig' }] };
  /** token -> user id */
  const issued = new Map<string, string>();
  const calls: string[] = [];

  const sign = async (payload: Record<string, unknown>) => {
    const input = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }))}.${b64url(JSON.stringify(payload))}`;
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, encoder.encode(input));
    return `${input}.${b64url(signature)}`;
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const origin = request.headers.get('origin');
      const cors: Record<string, string> = isLoopbackOrigin(origin)
        ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin' }
        : {};
      const json = (status: number, body: unknown) => {
        calls.push(`${request.method} ${url.pathname} ${status}`);
        return Response.json(body, { status, headers: cors });
      };

      if (request.method === 'OPTIONS') {
        calls.push(`OPTIONS ${url.pathname} 204`);
        return new Response(null, {
          status: 204,
          headers: {
            ...cors,
            'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': request.headers.get('access-control-request-headers') ?? '',
            'Access-Control-Max-Age': '600',
          },
        });
      }

      const bearer = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
      const route = `${request.method} ${url.pathname}`;
      switch (route) {
        case 'GET /.well-known/jwks.json':
          return json(200, jwks);
        case 'GET /api/v1/auth/session': {
          // Real time, not the page's frozen clock: the server checks exp against its own clock.
          const now = Math.floor(Date.now() / 1000);
          const name = cookieValue(request.headers.get('cookie'), USER_COOKIE);
          const user: StubUser = name && USER_NAME.test(name) ? await scenarioUser(name) : E2E_USER;
          const token = await sign({
            sub: user.id,
            email: user.email,
            username: user.username,
            roles: ROLES,
            iss: url.origin,
            iat: now,
            exp: now + 3600,
          });
          issued.set(token, user.id);
          return json(200, { token, user_id: user.id, email: user.email, username: user.username, roles: ROLES });
        }
        case 'POST /api/v1/auth/logout':
          return json(200, { ok: true });
        case 'GET /api/v1/me/exchanges': {
          const owner = issued.get(bearer);
          return owner
            ? json(200, E2E_ACCOUNTS.map((account) => ({ ...account, owner_user_id: owner })))
            : json(401, { error: 'unknown token' });
        }
        case 'POST /api/v1/internal/exchange-credentials': {
          if (request.headers.get('x-internal-secret') !== opts.internalSecret) return json(403, { error: 'bad internal secret' });
          const body = (await request.json().catch(() => ({}))) as { credential_id?: string; requester_user_id?: unknown };
          const account = E2E_ACCOUNTS.find((a) => a.id === body.credential_id);
          if (!account) return json(404, { error: 'no such credential' });
          return json(200, {
            api_key: 'e2e-paper-key',
            api_secret: 'e2e-paper-secret',
            credential_id: account.id,
            owner_user_id: typeof body.requester_user_id === 'string' ? body.requester_user_id : E2E_USER.id,
            access_level: account.access_level,
            read_only: account.read_only,
          });
        }
        default:
          return json(404, { error: `the e2e auth stub has no ${route}` });
      }
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, calls, stop: () => server.stop(true) };
}
