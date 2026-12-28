import { heldSignIns } from './heldSignIns';
import { OWN_CONNECTION, outboundTimeout } from './outboundFetch';
/**
 * Central exchange-account credential fetch + account proxy helpers against the
 * MarketMaker auth service (https://auth.marketmaker.cc).
 *
 * Two trust planes live here, and they must never be confused:
 *
 *  1. INTERNAL plane — `fetchCredentials()` calls the server-to-server endpoint
 *     `POST /api/v1/internal/exchange-credentials` with the header
 *     `X-Internal-Secret`, and the user's own session token in the body as
 *     proof that the user is there. The endpoint is the key service's
 *     (`EXCHANGE_KEYS_URL`, secret `EXCHANGE_KEYS_SECRET`), or the auth service's
 *     own while that is not set. This is the ONLY place plaintext exchange keys
 *     ever exist in this process. The browser never sees this secret and never
 *     receives the keys it unlocks. Instead of the token it can send a standing
 *     grant (`requestStandingGrant()`): the key service's own permission, asked for
 *     while the user is there, to give the trade keys of one account later.
 *
 *  2. USER plane — `proxyMeExchanges()` forwards account-management calls to
 *     `/api/v1/me/exchanges*` using the CALLER's own SSO bearer JWT. No internal
 *     secret is involved; auth scopes the response to that user.
 *
 * SECURITY: never log the internal secret, the user's token, or any returned
 * key material. Errors are surfaced as codes/messages with no secret content.
 */

const INTERNAL_CREDS_PATH = '/api/v1/internal/exchange-credentials';
const STANDING_PATH = '/api/v1/internal/standing-grants';

// The user-plane proxy reuses the public AUTH_URL (same host the client's SSO
// JWT was minted for), independent of the internal address above.
const AUTH_URL = (process.env.AUTH_URL || 'https://auth.marketmaker.cc').replace(/\/$/, '');

interface KeyService {
  url: string;
  /** Absent ⇒ the accountId trading flow is unavailable (fetchCredentials throws a clear 503), but the rest of the server still boots. */
  secret: string;
  /** It gives no keys without the user's session token. */
  needsSignIn: boolean;
}

/**
 * Who hands out exchange keys. EXCHANGE_KEYS_URL is the separate key service,
 * with a secret of its own: the auth secret (AUTH_INTERNAL_SECRET, which also
 * signs usage metering) is never sent there, so a missing
 * EXCHANGE_KEYS_SECRET means "not configured". Without it the auth service
 * hands them out; AUTH_INTERNAL_URL can point those calls at a private address.
 */
function keyService(env: Record<string, string | undefined> = process.env): KeyService {
  const separate = env.EXCHANGE_KEYS_URL?.trim();
  if (separate) return { url: separate.replace(/\/+$/, ''), secret: env.EXCHANGE_KEYS_SECRET?.trim() || '', needsSignIn: true };
  return { url: (env.AUTH_INTERNAL_URL || 'https://auth.marketmaker.cc').replace(/\/$/, ''), secret: env.AUTH_INTERNAL_SECRET || '', needsSignIn: false };
}

/** True when keys of central accounts come only on a user's sign-in: what the server does with no request ends with it. */
export const keysNeedSignIn = (env?: Record<string, string | undefined>): boolean => keyService(env).needsSignIn;

/**
 * Work for this user starts that will ask for keys with no request in hand:
 * keep their sign-in until the returned function is called. Nothing is kept
 * while the keys come without one.
 */
export const holdSignIn = (ssoUserId: string): (() => void) => (keysNeedSignIn() ? heldSignIns.hold(ssoUserId) : () => undefined);

export type AccessWant = 'trade' | 'read';

/** Resolved credentials of one account, kept in the server process. */
export interface ResolvedCredentials {
  apiKey: string;
  secret: string;
  password?: string;
  subAccount?: string;
  /** The access level the auth service actually granted for this fetch. */
  accessLevel: AccessWant;
  /** True when the credential/grant is read-only (server must never trade). */
  readOnly: boolean;
  credentialId: string;
  ownerUserId: string;
  /** The exchange of the account, where the service names it. */
  exchange?: string;
}

/**
 * Typed error so callers can map auth-service outcomes onto HTTP status codes
 * without leaking secret content. `status` mirrors the auth response (or 503
 * when the secret is unconfigured / the auth service is unreachable).
 */
export class AuthAccountsError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Auth-reported access level, when the failure was an access decision. */
    public readonly accessLevel?: AccessWant,
    public readonly readOnly?: boolean,
  ) {
    super(message);
    this.name = 'AuthAccountsError';
  }
}

// --- short-TTL credential cache ------------------------------------------------
// Keyed by (ssoUserId|credentialId|want). TTL ≤60s keeps a tight blast radius if
// a grant is revoked while caching: at most one minute of stale access. Cached
// values hold plaintext keys IN MEMORY ONLY — never persisted, never logged.
// Expired entries are pruned on access, before an insert into a full cache and by
// a periodic sweep (index.ts), so key material does not outlive its TTL for long.
const CRED_TTL_MS = 60_000;
// Hard cap: a burst of distinct (user|credential|want) keys cannot pile up plaintext
// key material. When full, the oldest insert is evicted first (Map insertion order).
const CRED_CACHE_MAX = 500;
interface CacheEntry { value: ResolvedCredentials; expiresAt: number; }
const credCache = new Map<string, CacheEntry>();

/** Drop expired entries; returns how many were removed. */
export function sweepCredentialCache(now: number = Date.now()): number {
  let removed = 0;
  for (const [key, entry] of credCache) {
    if (entry.expiresAt <= now) {
      credCache.delete(key);
      removed++;
    }
  }
  return removed;
}

/** Number of cached entries (tests and diagnostics; never exposes values). */
export function credentialCacheSize(): number {
  return credCache.size;
}

function cacheCredentials(key: string, value: ResolvedCredentials): void {
  credCache.delete(key); // re-insert at the end so eviction follows fetch order
  if (credCache.size >= CRED_CACHE_MAX) sweepCredentialCache();
  while (credCache.size >= CRED_CACHE_MAX) {
    const oldest = credCache.keys().next().value;
    if (oldest === undefined) break;
    credCache.delete(oldest);
  }
  credCache.set(key, { value, expiresAt: Date.now() + CRED_TTL_MS });
}

/**
 * Fetches under way, so the widgets of one page asking for the same account at
 * once cost one call (the key service counts and journals each). Shared only
 * between callers with the same proof: a refused one fails nobody else.
 */
const inFlight = new Map<string, { proof: string | undefined; keys: Promise<ResolvedCredentials> }>();

function cacheKey(ssoUserId: string, credentialId: string, want: AccessWant): string {
  return `${ssoUserId}|${credentialId}|${want}`;
}

interface InternalCredsResponse {
  api_key?: string;
  api_secret?: string;
  passphrase?: string;
  sub_account?: string;
  credential_id?: string;
  owner_user_id?: string;
  exchange?: string;
  access_level?: AccessWant;
  read_only?: boolean;
  error?: string;
}

/**
 * Resolve decrypted exchange credentials for a user + credential at a requested
 * access level, via the auth internal endpoint.
 *
 * `userToken` is the session token of that user: the request's own, or the one
 * kept for work with no request (heldSignIns). `grantId` stands in for it with a
 * standing grant of that user, for trading only.
 *
 * @throws AuthAccountsError 503 when the internal secret is unconfigured or the
 *   service is unreachable; 401 when it did not accept the user's sign-in (or
 *   there is none and it needs one); 403 when the requester lacks a sufficient
 *   grant, or asked for `trade` on a read-only/read-grant credential; 404
 *   unknown credential; 429 too many calls; 400 on a bad internal request (this
 *   should not happen in normal operation).
 */
export async function fetchCredentials(args: {
  ssoUserId: string;
  credentialId: string;
  want?: AccessWant;
  userToken?: string;
  grantId?: string;
}): Promise<ResolvedCredentials> {
  const want: AccessWant = args.want ?? 'trade';
  const { ssoUserId, credentialId, userToken } = args;
  const service = keyService();

  if (!service.secret) {
    throw new AuthAccountsError(503, 'central account credentials are not configured on this server');
  }

  const key = cacheKey(ssoUserId, credentialId, want);
  const hit = credCache.get(key);
  if (hit) {
    if (hit.expiresAt > Date.now()) return hit.value;
    credCache.delete(key); // prune on access
  }

  // The auth service knows no grants, and needs none.
  const grantId = service.needsSignIn ? args.grantId : undefined;
  if (service.needsSignIn && !userToken && !grantId) throw new AuthAccountsError(401, SIGN_IN_AGAIN);

  const running = inFlight.get(key);
  const proof = grantId ?? userToken;
  if (running && running.proof === proof) return running.keys;
  const flight = { proof, keys: requestCredentials(service, { ssoUserId, credentialId, want, userToken, grantId }) };
  inFlight.set(key, flight);
  try {
    const value = await flight.keys;
    // Not cached when the account was edited meanwhile (invalidateCredentialCache): these may be its old keys.
    if (inFlight.get(key) === flight) cacheCredentials(key, value);
    return value;
  } finally {
    if (inFlight.get(key) === flight) inFlight.delete(key);
  }
}

/**
 * What the accounts service said, when it may go on to the user: a short
 * sentence with nothing in it that looks like a key (a long run of key
 * characters) and none of `never`. '' otherwise.
 */
export function safeWords(said: unknown, never: readonly (string | undefined)[] = []): string {
  if (typeof said !== 'string' || !said.trim() || said.length > 200) return '';
  if (never.some((s) => s && said.includes(s))) return '';
  const looksLikeKey = (run: string) => run.length >= 32 || /\d/.test(run);
  return (said.match(/[A-Za-z0-9+/=_-]{16,}/g) ?? []).some(looksLikeKey) ? '' : said;
}

const SIGN_IN_AGAIN = 'The accounts service did not accept the sign-in. Sign in again.';
const MISCONFIGURED = 'central account credentials are misconfigured on this server';
const GRANT_OVER = 'The permission to use this account without a sign-in is over.';
const NO_GRANTS = 'The key service lets no order fire while its owner is signed out.';
/** Refusals (403) whose words are for this server: the status and the sentence the user gets instead. */
const REFUSALS = new Map<string, readonly [status: number, say: string]>([
  ['user token invalid', [401, SIGN_IN_AGAIN]],
  ['client address not allowed', [503, MISCONFIGURED]],
  ['https required', [503, MISCONFIGURED]],
  ['standing grant invalid', [401, GRANT_OVER]],
  ['standing grant expired', [401, GRANT_OVER]],
  ['standing grants are turned off', [403, NO_GRANTS]],
]);

/** One call to the key service. `user` is the one whose token goes with it. Throws AuthAccountsError on a refusal. */
async function callKeyService<T extends { error?: string; access_level?: AccessWant; read_only?: boolean }>(
  service: KeyService,
  path: string,
  body: Record<string, unknown>,
  user?: { ssoUserId: string; token: string | undefined },
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${service.url}${path}`, {
      ...OWN_CONNECTION,
      method: 'POST',
      signal: outboundTimeout(),
      headers: {
        'Content-Type': 'application/json',
        // Server-to-server secret. NEVER logged.
        'X-Internal-Secret': service.secret,
      },
      body: JSON.stringify({
        ...body,
        // The user's own session, as proof. NEVER logged.
        ...(user?.token ? { user_token: user.token } : {}),
      }),
    });
  } catch {
    // Network/DNS/TLS failure or timeout reaching auth — not the caller's fault.
    throw new AuthAccountsError(503, 'auth service is unreachable');
  }

  let payload = {} as T;
  try {
    payload = (await res.json()) as T;
  } catch {
    // Non-JSON body (e.g. an upstream proxy error page).
    if (!res.ok) throw new AuthAccountsError(res.status === 401 ? 503 : res.status, 'credential fetch failed');
  }
  if (res.ok) return payload;

  // Its words go on to the user, so not when they repeat what we sent as proof, or hold a key.
  const said = safeWords(payload.error, [service.secret, user?.token]);
  // 401 from the internal endpoint means OUR secret is wrong/missing, 410 that the keys moved
  // to another service — a server misconfiguration, not a client problem, so surface it as 503.
  if (res.status === 401 || res.status === 410 || res.status === 503) {
    throw new AuthAccountsError(503, MISCONFIGURED);
  }
  if (res.status === 429) {
    throw new AuthAccountsError(429, 'Too many account requests right now. Try again in a minute.');
  }
  if (res.status === 403) {
    if (said === 'user token invalid' && user?.token) heldSignIns.drop(user.ssoUserId, user.token);
    const known = REFUSALS.get(said);
    if (known) throw new AuthAccountsError(known[0], known[1]);
    throw new AuthAccountsError(
      403,
      said || 'not permitted for this account at the requested access level',
      payload.access_level,
      payload.read_only,
    );
  }
  if (res.status === 404) {
    // The key service names a missing account; any other 404 on this path is one that has no grants yet.
    if (path === STANDING_PATH && said !== 'credentials not found') throw new AuthAccountsError(403, NO_GRANTS);
    throw new AuthAccountsError(404, 'exchange account not found');
  }
  throw new AuthAccountsError(res.status || 502, said || 'credential fetch failed');
}

/** A key service's permission to use one account for trading with no sign-in, until a time. */
export interface StandingGrant {
  id: string;
  untilUs: number;
}

/**
 * Asks the key service to give this account's trade keys to this server later,
 * with no sign-in of the user, for `forUs` from now (it may cut that to its own
 * maximum). Only the user's own session token can ask. The id opens nothing
 * without this server's secret and address.
 */
export async function requestStandingGrant(args: { ssoUserId: string; credentialId: string; userToken?: string | undefined; forUs: number }): Promise<StandingGrant> {
  const service = keyService();
  if (!service.secret) throw new AuthAccountsError(503, 'central account credentials are not configured on this server');
  if (!service.needsSignIn) throw new AuthAccountsError(400, 'this server needs no sign-in for the keys of this account');
  if (!args.userToken) throw new AuthAccountsError(401, SIGN_IN_AGAIN);
  const r = await callKeyService<{ grant_id?: string; expires_ts_us?: number; error?: string }>(
    service,
    STANDING_PATH,
    { credential_id: args.credentialId, requester_user_id: args.ssoUserId, ttl_us: args.forUs },
    { ssoUserId: args.ssoUserId, token: args.userToken },
  );
  if (typeof r.grant_id !== 'string' || !r.grant_id || !Number.isSafeInteger(r.expires_ts_us)) throw new AuthAccountsError(502, 'the key service answered with no permission');
  return { id: r.grant_id, untilUs: r.expires_ts_us! };
}

/** Ends a standing grant; one that has ended already is no error. */
export async function revokeStandingGrant(grantId: string): Promise<void> {
  const service = keyService();
  // The key service it came from is no longer set here: the grant opens nothing without it, and ends on its own.
  if (!service.secret || !service.needsSignIn) return;
  await callKeyService(service, `${STANDING_PATH}/revoke`, { grant_id: grantId });
}

/** The keys of one account, from the key service. */
async function requestCredentials(
  service: KeyService,
  { ssoUserId, credentialId, want, userToken, grantId }: { ssoUserId: string; credentialId: string; want: AccessWant; userToken: string | undefined; grantId: string | undefined },
): Promise<ResolvedCredentials> {
  const payload = await callKeyService<InternalCredsResponse>(
    service,
    INTERNAL_CREDS_PATH,
    // One proof: the key service refuses a call with both.
    { credential_id: credentialId, requester_user_id: ssoUserId, want, ...(grantId ? { grant_id: grantId } : {}) },
    { ssoUserId, token: grantId ? undefined : userToken },
  );

  if (!payload.api_key || !payload.api_secret) {
    throw new AuthAccountsError(502, 'auth returned an incomplete credential');
  }

  // Defense in depth: if we asked to trade but auth handed back a read-only
  // result, refuse here too rather than letting a trade proceed.
  const accessLevel: AccessWant = payload.access_level ?? want;
  const readOnly = payload.read_only ?? (accessLevel === 'read');
  if (want === 'trade' && (accessLevel !== 'trade' || readOnly)) {
    throw new AuthAccountsError(403, 'account is read-only; trading is not permitted', accessLevel, readOnly);
  }

  return {
    apiKey: payload.api_key,
    secret: payload.api_secret,
    password: payload.passphrase || undefined,
    ...(payload.sub_account?.trim() ? { subAccount: payload.sub_account.trim() } : {}),
    accessLevel,
    readOnly,
    credentialId: payload.credential_id || credentialId,
    ownerUserId: payload.owner_user_id || '',
    ...(payload.exchange ? { exchange: payload.exchange } : {}),
  };
}

/** Test/maintenance hook: drop all cached credentials immediately. */
export function clearCredentialCache(): void {
  credCache.clear();
  inFlight.clear();
}

/** Drop cached key material for one credential after it is edited or deleted. */
export function invalidateCredentialCache(credentialId: string): void {
  for (const key of credCache.keys()) {
    if (key.split('|')[1] === credentialId) credCache.delete(key);
  }
  for (const key of inFlight.keys()) {
    if (key.split('|')[1] === credentialId) inFlight.delete(key);
  }
}

// --- user-plane account-management proxy --------------------------------------

export interface ProxyResult {
  status: number;
  /** Parsed JSON body from auth, or a synthesized error body. */
  body: unknown;
}

/**
 * Forward an account-management request to auth `/api/v1/me/exchanges*` using the
 * caller's own SSO bearer JWT. The terminal stays a single API origin and the
 * browser never calls auth cross-origin. Pass auth's JSON + status straight back.
 *
 * `subPath` is appended to `/api/v1/me/exchanges` (e.g. '', '/:id', '/:id/grants').
 */
export async function proxyMeExchanges(args: {
  bearer: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  subPath?: string;
  body?: unknown;
}): Promise<ProxyResult> {
  const { bearer, method, subPath = '', body } = args;
  const url = `${AUTH_URL}/api/v1/me/exchanges${subPath}`;

  let res: Response;
  try {
    res = await fetch(url, {
      ...OWN_CONNECTION,
      method,
      signal: outboundTimeout(),
      headers: {
        Authorization: `Bearer ${bearer}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    return { status: 503, body: { error: 'auth service is unreachable' } };
  }

  // Pass through auth's JSON. If the body isn't JSON, synthesize one preserving
  // the status so the client still sees the right code.
  let parsed: unknown = null;
  const text = await res.text();
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = { error: 'auth returned a non-JSON response' }; }
  }
  return { status: res.status, body: parsed };
}
