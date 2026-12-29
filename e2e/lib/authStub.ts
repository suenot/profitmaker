/**
 * A stand-in for auth.marketmaker.cc on loopback. It signs a user in with an
 * RS256 session JWT (its own key pair, published as JWKS), keeps invented
 * paper accounts for that user (list, add, edit, remove, share), and answers
 * the server's internal credentials call with dummy keys. Every request is
 * logged for the run report, never with a body.
 *
 * With `keyServiceSecret` it also stands in for the separate key service: asked
 * with that secret, it gives keys only with the session token of the user they
 * are asked for, as that service does.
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
    has_sub_account: false,
    sandbox: false,
    owner_user_id: E2E_USER.id,
    access_level: 'trade',
    shared: false,
    created_at: '2026-12-01T00:00:00.000Z',
    api_key_suffix: 'E2E1',
  },
] as const;

type Access = 'read' | 'trade';

/** An account as the stub keeps it: keys only as "there is one" and a suffix, like auth's answers. */
interface StubAccount {
  id: string;
  exchange: string;
  label: string | null;
  read_only: boolean;
  has_ro_keys: boolean;
  has_sub_account: boolean;
  sandbox: boolean;
  owner_user_id: string;
  created_at: string;
  api_key_suffix: string;
  grants: { id: string; grantee_user_id: string; grantee_email: string; access_level: Access; created_at: string }[];
}

const ROLES = { profitmaker: 'user' } as const;
/** The scenario user with this name runs the server: it may install and remove modules. */
const ADMIN_NAME = 'admin';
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

/** The user behind an email of this stub (`e2e@example.test`, `e2e+<name>@example.test`), as auth finds a grantee. */
async function userByEmail(email: string): Promise<StubUser | null> {
  if (email === E2E_USER.email) return E2E_USER;
  const name = /^e2e\+([a-z0-9-]{1,40})@example\.test$/.exec(email)?.[1];
  return name ? scenarioUser(name) : null;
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

export async function startAuthStub(opts: {
  internalSecret: string;
  keyServiceSecret?: string;
  /**
   * Every user's first account has an id of its own, as with auth. Without it
   * they all have the ids of E2E_ACCOUNTS, which the browser run looks for, and
   * so one paper account, because a paper account is known by that id.
   */
  ownAccountIds?: boolean;
}): Promise<AuthStub> {
  const keys = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const publicJwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const jwks = { keys: [{ kty: publicJwk.kty, n: publicJwk.n, e: publicJwk.e, kid: KID, alg: 'RS256', use: 'sig' }] };
  /** token -> user id */
  const issued = new Map<string, string>();
  /** Standing grants of the key service: id -> whose, for which account, until when. */
  const standing = new Map<string, { userId: string; credentialId: string; untilUs: number }>();
  const calls: string[] = [];
  /** user id -> own accounts; a user starts with E2E_ACCOUNTS. */
  const accounts = new Map<string, StubAccount[]>();
  const accountsOf = (userId: string): StubAccount[] => {
    let own = accounts.get(userId);
    if (!own) {
      const idOf = (id: string) => (opts.ownAccountIds ? `${id.slice(0, 19)}a0${id.slice(-2)}${userId.slice(23)}` : id);
      own = E2E_ACCOUNTS.map(({ access_level: _access, shared: _shared, ...a }) => ({ ...a, id: idOf(a.id), owner_user_id: userId, grants: [] }));
      accounts.set(userId, own);
    }
    return own;
  };
  const ownRow = ({ grants: _grants, ...a }: StubAccount) => ({ ...a, access_level: 'trade' as const, shared: false });
  /** What auth lists: own accounts, then those other users share (without the key suffix and the word on a sub-account, never above what the account allows). */
  const listFor = (userId: string) => {
    const own = accountsOf(userId).map(ownRow);
    const shared = [...accounts.values()].flat().flatMap((a) => {
      const grant = a.grants.find((g) => g.grantee_user_id === userId);
      if (!grant) return [];
      const { api_key_suffix: _suffix, has_sub_account: _named, ...row } = ownRow(a);
      return [{ ...row, access_level: a.read_only ? ('read' as const) : grant.access_level, shared: true }];
    });
    return [...own, ...shared];
  };

  /** /api/v1/me/exchanges and below, with the statuses and texts of auth. */
  const meExchanges = async (method: string, path: string[], userId: string, body: Record<string, unknown>): Promise<[number, unknown]> => {
    const own = accountsOf(userId);
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const taken = (exchange: string, label: string | null, except?: string) => own.some((a) => a.id !== except && a.exchange === exchange && (a.label ?? '') === (label ?? ''));
    const [id, sub, grantId] = path;
    if (!id) {
      if (method === 'GET') return [200, listFor(userId)];
      if (method !== 'POST') return [405, { error: 'method not allowed' }];
      const exchange = str(body.exchange).toLowerCase();
      const label = str(body.label) || null;
      if (!exchange || !str(body.api_key) || !str(body.api_secret)) return [400, { error: 'exchange, api_key and api_secret are required' }];
      if (taken(exchange, label)) return [409, { error: 'an account with this exchange and label already exists' }];
      const account: StubAccount = {
        id: crypto.randomUUID(), exchange, label, read_only: body.read_only === true, has_ro_keys: false, has_sub_account: str(body.sub_account) !== '',
        sandbox: str(body.api_key).startsWith('mk_live_'), owner_user_id: userId,
        created_at: new Date().toISOString(), api_key_suffix: str(body.api_key).slice(-4), grants: [],
      };
      own.push(account);
      return [201, { id: account.id, exchange, label, read_only: account.read_only, api_key_suffix: account.api_key_suffix }];
    }
    const account = own.find((a) => a.id === id);
    if (!account) return [404, { error: 'not found' }];
    if (!sub) {
      if (method === 'DELETE') {
        own.splice(own.indexOf(account), 1);
        return [200, { ok: true }];
      }
      if (method !== 'PATCH') return [405, { error: 'method not allowed' }];
      if (typeof body.label === 'string' && taken(account.exchange, str(body.label) || null, id)) return [409, { error: 'an account with this exchange and label already exists' }];
      if (typeof body.label === 'string') account.label = str(body.label) || null;
      if (typeof body.read_only === 'boolean') account.read_only = body.read_only;
      if (typeof body.api_key_ro === 'string') account.has_ro_keys = str(body.api_key_ro) !== '';
      if (typeof body.sub_account === 'string') account.has_sub_account = str(body.sub_account) !== '';
      if (str(body.api_key)) {
        account.api_key_suffix = str(body.api_key).slice(-4);
        account.sandbox = str(body.api_key).startsWith('mk_live_');
      }
      return [200, {
        id, exchange: account.exchange, label: account.label, read_only: account.read_only, has_ro_keys: account.has_ro_keys,
        api_key_suffix: str(body.api_key) ? account.api_key_suffix : null,
      }];
    }
    if (sub !== 'grants') return [404, { error: 'not found' }];
    if (method === 'GET') return [200, account.grants];
    if (method === 'POST') {
      const grantee = await userByEmail(str(body.grantee_email));
      if (!grantee) return [404, { error: 'grantee user not found' }];
      if (grantee.id === userId) return [400, { error: 'cannot grant to yourself' }];
      const access: Access = body.access_level === 'trade' ? 'trade' : 'read';
      let grant = account.grants.find((g) => g.grantee_user_id === grantee.id);
      if (grant) grant.access_level = access;
      else account.grants.push((grant = { id: crypto.randomUUID(), grantee_user_id: grantee.id, grantee_email: grantee.email, access_level: access, created_at: new Date().toISOString() }));
      return [201, { id: grant.id, access_level: access }];
    }
    const index = account.grants.findIndex((g) => g.id === grantId);
    if (method !== 'DELETE' || index < 0) return [404, { error: 'grant not found' }];
    account.grants.splice(index, 1);
    return [200, { ok: true }];
  };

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
      const exchanges = /^\/api\/v1\/me\/exchanges(\/.*)?$/.exec(url.pathname);
      if (exchanges) {
        const userId = issued.get(bearer);
        if (!userId) return json(401, { error: 'unknown token' });
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        return json(...(await meExchanges(request.method, (exchanges[1] ?? '').split('/').filter(Boolean), userId, body)));
      }
      switch (route) {
        case 'GET /.well-known/jwks.json':
          return json(200, jwks);
        case 'GET /api/v1/auth/session': {
          // Real time, not the page's frozen clock: the server checks exp against its own clock.
          const now = Math.floor(Date.now() / 1000);
          const name = cookieValue(request.headers.get('cookie'), USER_COOKIE);
          const user: StubUser = name && USER_NAME.test(name) ? await scenarioUser(name) : E2E_USER;
          const roles = name === ADMIN_NAME ? { profitmaker: 'admin' } : ROLES;
          const token = await sign({
            sub: user.id,
            email: user.email,
            username: user.username,
            roles,
            iss: url.origin,
            iat: now,
            exp: now + 3600,
          });
          issued.set(token, user.id);
          return json(200, { token, user_id: user.id, email: user.email, username: user.username, roles });
        }
        case 'POST /api/v1/auth/logout':
          return json(200, { ok: true });
        case 'POST /api/v1/internal/exchange-credentials': {
          const secret = request.headers.get('x-internal-secret');
          const keyService = !!opts.keyServiceSecret && secret === opts.keyServiceSecret;
          if (!keyService && secret !== opts.internalSecret) return json(403, { error: 'bad internal secret' });
          const body = (await request.json().catch(() => ({}))) as { credential_id?: string; requester_user_id?: unknown; user_token?: unknown; grant_id?: unknown };
          if (keyService && typeof body.grant_id === 'string') {
            const grant = standing.get(body.grant_id);
            if (!grant || grant.userId !== body.requester_user_id || grant.credentialId !== body.credential_id) return json(403, { error: 'standing grant invalid' });
            if (grant.untilUs <= Date.now() * 1000) return json(403, { error: 'standing grant expired' });
          } else if (keyService && (typeof body.user_token !== 'string' || issued.get(body.user_token) !== body.requester_user_id)) return json(403, { error: 'user token invalid' });
          const requester = typeof body.requester_user_id === 'string' ? body.requester_user_id : E2E_USER.id;
          const account = listFor(requester).find((a) => a.id === body.credential_id);
          if (!account) return json(404, { error: 'no such credential' });
          return json(200, {
            api_key: 'e2e-paper-key',
            api_secret: 'e2e-paper-secret',
            credential_id: account.id,
            owner_user_id: account.owner_user_id,
            exchange: account.exchange,
            access_level: account.access_level,
            read_only: account.read_only,
          });
        }
        case 'POST /api/v1/internal/standing-grants':
        case 'POST /api/v1/internal/standing-grants/revoke': {
          if (!opts.keyServiceSecret || request.headers.get('x-internal-secret') !== opts.keyServiceSecret) return json(401, { error: 'invalid internal secret' });
          const body = (await request.json().catch(() => ({}))) as { credential_id?: string; requester_user_id?: string; user_token?: string; ttl_us?: number; grant_id?: string };
          if (url.pathname.endsWith('/revoke')) return json(200, { revoked: standing.delete(body.grant_id ?? '') });
          if (!body.requester_user_id || issued.get(body.user_token ?? '') !== body.requester_user_id) return json(403, { error: 'user token invalid' });
          const account = listFor(body.requester_user_id).find((a) => a.id === body.credential_id);
          if (!account || !Number.isSafeInteger(body.ttl_us)) return json(400, { error: 'bad request' });
          const id = crypto.randomUUID();
          const untilUs = Date.now() * 1000 + body.ttl_us!;
          standing.set(id, { userId: body.requester_user_id, credentialId: account.id, untilUs });
          return json(200, { grant_id: id, expires_ts_us: untilUs });
        }
        default:
          return json(404, { error: `the e2e auth stub has no ${route}` });
      }
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, calls, stop: () => server.stop(true) };
}
