import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Unit tests for authAccounts.ts — fully mocked, no network.
 *
 * Each test sets the env, then dynamically imports a fresh copy of the module
 * (vi.resetModules): AUTH_URL is read at module load, the key service and its
 * secret on each call.
 * global fetch is stubbed per-test; secrets used here are dummy literals.
 */

type FetchResult = { status: number; ok?: boolean; body: unknown; nonJson?: string };

/** Build a Response-like stub matching what authAccounts reads (.ok/.status/.json/.text). */
function makeResponse(r: FetchResult): Response {
  const ok = r.ok ?? (r.status >= 200 && r.status < 300);
  return {
    ok,
    status: r.status,
    json: async () => {
      if (r.nonJson !== undefined) throw new SyntaxError('not json');
      return r.body;
    },
    text: async () => (r.nonJson !== undefined ? r.nonJson : JSON.stringify(r.body)),
  } as unknown as Response;
}

/** Import a fresh authAccounts with the given env applied at load time. */
async function importFresh(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return import('./authAccounts');
}

const SECRET_ENV = {
  AUTH_INTERNAL_SECRET: 'unit-test-internal-secret',
  AUTH_INTERNAL_URL: 'https://auth.test',
  AUTH_URL: 'https://auth.test',
};

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchCredentials', () => {
  it('returns the decrypted credentials on a 200 trade response', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () =>
      makeResponse({
        status: 200,
        body: {
          api_key: 'KEY123',
          api_secret: 'SEC456',
          passphrase: 'PASS789',
          credential_id: 'cred-1',
          owner_user_id: 'owner-1',
          access_level: 'trade',
          read_only: false,
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const creds = await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'trade' });

    expect(creds).toMatchObject({
      apiKey: 'KEY123',
      secret: 'SEC456',
      password: 'PASS789',
      accessLevel: 'trade',
      readOnly: false,
      credentialId: 'cred-1',
      ownerUserId: 'owner-1',
    });

    // It hit the internal endpoint with the X-Internal-Secret header and the
    // requester_user_id body — and never logged/exposed the secret in the URL.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://auth.test/api/v1/internal/exchange-credentials');
    expect((init.headers as Record<string, string>)['X-Internal-Secret']).toBe('unit-test-internal-secret');
    const sentBody = JSON.parse(init.body as string);
    expect(sentBody).toMatchObject({ credential_id: 'cred-1', requester_user_id: 'u1', want: 'trade' });
  });

  it('throws a 403 AuthAccountsError when want=trade but auth returns read-only', async () => {
    const { fetchCredentials, AuthAccountsError } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () =>
      makeResponse({
        status: 403,
        body: { error: 'read-only grant', access_level: 'read', read_only: true },
      }),
    ));

    await expect(
      fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'trade' }),
    ).rejects.toMatchObject({ status: 403 });

    // And the error is the typed class carrying the access decision.
    const err = await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'trade' }).catch((e) => e);
    expect(err).toBeInstanceOf(AuthAccountsError);
    expect(err.accessLevel).toBe('read');
    expect(err.readOnly).toBe(true);
  });

  it('defense-in-depth: refuses trade keys when a 200 response is read-only', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    // Auth (incorrectly) returned 200 with a read-only access level for a trade
    // request — fetchCredentials must still refuse with 403, not hand back keys.
    vi.stubGlobal('fetch', vi.fn(async () =>
      makeResponse({
        status: 200,
        body: { api_key: 'K', api_secret: 'S', access_level: 'read', read_only: true },
      }),
    ));

    await expect(
      fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'trade' }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('returns read keys for want=read (read access is sufficient)', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () =>
      makeResponse({
        status: 200,
        body: { api_key: 'ROK', api_secret: 'ROS', access_level: 'read', read_only: true },
      }),
    ));

    const creds = await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' });
    expect(creds).toMatchObject({ apiKey: 'ROK', secret: 'ROS', accessLevel: 'read', readOnly: true });
  });

  it('maps a 404 to AuthAccountsError 404', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 404, body: { error: 'nope' } })));
    await expect(
      fetchCredentials({ ssoUserId: 'u1', credentialId: 'missing', want: 'read' }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('maps a 401 (our secret wrong) to a 503 server-misconfig error', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 401, body: { error: 'bad secret' } })));
    await expect(
      fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('throws 503 when AUTH_INTERNAL_SECRET is unconfigured (no fetch attempted)', async () => {
    const { fetchCredentials } = await importFresh({ ...SECRET_ENV, AUTH_INTERNAL_SECRET: undefined });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' }),
    ).rejects.toMatchObject({ status: 503 });
    // Must short-circuit before any network call.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws 503 when the auth service is unreachable (fetch rejects)', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    await expect(
      fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('bounds the credential fetch with a live timeout signal (#98)', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => { throw new TypeError('network down'); });
    vi.stubGlobal('fetch', fetchMock);
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' }).catch(() => undefined);
    const init = fetchMock.mock.calls[0][1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
  });

  it('throws 503 when the auth service times out, same as unreachable (#98)', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('The operation timed out.', 'TimeoutError'); }));
    await expect(
      fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' }),
    ).rejects.toMatchObject({ status: 503, message: 'auth service is unreachable' });
  });

  it('throws 502 when a 200 response is missing key material', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 200, body: { access_level: 'read' } })));
    await expect(
      fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('caches within the TTL: a second call does NOT refetch', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () =>
      makeResponse({ status: 200, body: { api_key: 'K', api_secret: 'S', access_level: 'read', read_only: true } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const a = await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' });
    const b = await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' });

    expect(a).toEqual(b);
    expect(fetchMock).toHaveBeenCalledTimes(1); // served from cache the 2nd time
  });

  it('cache key separates (ssoUserId, credentialId, want): different want refetches', async () => {
    const { fetchCredentials } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () =>
      makeResponse({ status: 200, body: { api_key: 'K', api_secret: 'S', access_level: 'trade', read_only: false } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' });
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'trade' });
    await fetchCredentials({ ssoUserId: 'u2', credentialId: 'cred-1', want: 'read' });
    // Three distinct keys → three fetches.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('clearCredentialCache forces a refetch', async () => {
    const { fetchCredentials, clearCredentialCache } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () =>
      makeResponse({ status: 200, body: { api_key: 'K', api_secret: 'S', access_level: 'read', read_only: true } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' });
    clearCredentialCache();
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('invalidateCredentialCache evicts only the edited credential', async () => {
    const { fetchCredentials, invalidateCredentialCache } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () =>
      makeResponse({ status: 200, body: { api_key: 'K', api_secret: 'S', access_level: 'read', read_only: true } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' });
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-2', want: 'read' });
    invalidateCredentialCache('cred-1');
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'read' });
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-2', want: 'read' });

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('credential cache hygiene', () => {
  const okBody = { api_key: 'K', api_secret: 'S', access_level: 'trade', read_only: false };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('prunes an expired entry on access and refetches', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { fetchCredentials, credentialCacheSize } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () => makeResponse({ status: 200, body: okBody }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'trade' });
    vi.setSystemTime(new Date('2026-01-01T00:01:01Z')); // past the 60 s TTL
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-1', want: 'trade' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(credentialCacheSize()).toBe(1);
  });

  it('sweepCredentialCache drops only expired entries', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { fetchCredentials, sweepCredentialCache, credentialCacheSize } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 200, body: okBody })));

    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'old-1', want: 'trade' });
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'old-2', want: 'trade' });
    vi.setSystemTime(new Date('2026-01-01T00:00:45Z'));
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'fresh', want: 'trade' });
    vi.setSystemTime(new Date('2026-01-01T00:01:10Z')); // old-* expired, fresh still valid

    expect(sweepCredentialCache()).toBe(2);
    expect(credentialCacheSize()).toBe(1);
  });

  it('caps the cache at 500 entries and evicts the oldest first', async () => {
    const { fetchCredentials, credentialCacheSize } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () => makeResponse({ status: 200, body: okBody }));
    vi.stubGlobal('fetch', fetchMock);

    for (let i = 0; i < 501; i++) {
      await fetchCredentials({ ssoUserId: 'u1', credentialId: `cred-${i}`, want: 'trade' });
    }
    expect(credentialCacheSize()).toBe(500);

    // cred-500 (newest) is still cached; cred-0 (oldest) was evicted and refetches.
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-500', want: 'trade' });
    expect(fetchMock).toHaveBeenCalledTimes(501);
    await fetchCredentials({ ssoUserId: 'u1', credentialId: 'cred-0', want: 'trade' });
    expect(fetchMock).toHaveBeenCalledTimes(502);
  });
});

describe('a key service that gives keys on the user\'s sign-in (EXCHANGE_KEYS_URL)', () => {
  const KEYS_ENV = { ...SECRET_ENV, EXCHANGE_KEYS_URL: 'https://keys.test/', EXCHANGE_KEYS_SECRET: 'unit-test-key-service-secret' };
  const okBody = { api_key: 'K', api_secret: 'S', access_level: 'trade', read_only: false };
  const ask = { ssoUserId: 'u1', credentialId: 'cred-1', want: 'trade' as const, userToken: 'jwt-of-u1' };

  afterEach(() => {
    delete process.env.EXCHANGE_KEYS_URL;
    delete process.env.EXCHANGE_KEYS_SECRET;
  });

  it('sends the user\'s token to the present service too, which needs none', async () => {
    const { fetchCredentials, keysNeedSignIn } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => makeResponse({ status: 200, body: okBody }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchCredentials(ask);
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({ credential_id: 'cred-1', requester_user_id: 'u1', want: 'trade', user_token: 'jwt-of-u1' });
    expect(keysNeedSignIn()).toBe(false);
    await fetchCredentials({ ...ask, credentialId: 'cred-2', userToken: undefined });
    expect(JSON.parse(fetchMock.mock.calls[1]![1]!.body as string)).not.toHaveProperty('user_token');
  });

  it('asks the key service with its own secret, on a connection of its own', async () => {
    const { fetchCredentials, keysNeedSignIn } = await importFresh(KEYS_ENV);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => makeResponse({ status: 200, body: okBody }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchCredentials(ask);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://keys.test/api/v1/internal/exchange-credentials');
    expect((init!.headers as Record<string, string>)['X-Internal-Secret']).toBe('unit-test-key-service-secret');
    expect(init).toMatchObject({ keepalive: false });
    expect(keysNeedSignIn()).toBe(true);
  });

  it('never sends the auth service\'s secret to the key service', async () => {
    const { fetchCredentials } = await importFresh({ ...KEYS_ENV, EXCHANGE_KEYS_SECRET: undefined });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchCredentials(ask)).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for a sign-in without calling when there is no token, but gives keys it still has', async () => {
    const { fetchCredentials } = await importFresh(KEYS_ENV);
    const fetchMock = vi.fn(async () => makeResponse({ status: 200, body: okBody }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchCredentials({ ...ask, userToken: undefined })).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).not.toHaveBeenCalled();
    await fetchCredentials(ask);
    expect(await fetchCredentials({ ...ask, userToken: undefined })).toMatchObject({ apiKey: 'K' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [403, 'user token invalid', 401],
    [403, 'client address not allowed', 503],
    [403, 'no access to these credentials', 403],
    [401, 'invalid internal secret', 503],
    [410, 'moved', 503],
    [429, 'rate limited', 429],
    [503, 'access journal unavailable', 503],
  ])('answers its %i "%s" with %i', async (status, error, expected) => {
    const { fetchCredentials } = await importFresh(KEYS_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status, body: { error } })));
    await expect(fetchCredentials(ask)).rejects.toMatchObject({ status: expected });
  });

  it('keeps no sign-in the key service refused', async () => {
    const { fetchCredentials, holdSignIn } = await importFresh(KEYS_ENV);
    const { heldSignIns } = await import('./heldSignIns');
    const { UnsecuredJWT } = await import('jose');
    const token = new UnsecuredJWT({}).setSubject('u1').setExpirationTime('1h').encode();
    const release = holdSignIn('u1');
    heldSignIns.offer('u1', token);
    expect(heldSignIns.token('u1')).toBe(token);
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 403, body: { error: 'user token invalid' } })));
    await fetchCredentials({ ...ask, userToken: token }).catch(() => undefined);
    expect(heldSignIns.token('u1')).toBeUndefined();
    release();
    expect(heldSignIns.size()).toBe(0);
  });

  it('holds nobody\'s sign-in while keys come without one', async () => {
    const { holdSignIn } = await importFresh(SECRET_ENV);
    const { heldSignIns } = await import('./heldSignIns');
    holdSignIn('u1');
    expect(heldSignIns.size()).toBe(0);
  });

  it('asks once for simultaneous requests of one sign-in', async () => {
    const { fetchCredentials } = await importFresh(KEYS_ENV);
    const fetchMock = vi.fn(async () => makeResponse({ status: 200, body: okBody }));
    vi.stubGlobal('fetch', fetchMock);
    const both = await Promise.all([fetchCredentials(ask), fetchCredentials(ask)]);
    expect(both.map((c) => c.apiKey)).toEqual(['K', 'K']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('writes neither the token nor a secret to the log or an error', async () => {
    const { fetchCredentials } = await importFresh(KEYS_ENV);
    const lines: unknown[][] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...args) => void lines.push(args));
    const said: string[] = [];
    const answers = [403, 401, 429, 500].map((status) => async () => makeResponse({ status, body: { error: 'user token invalid jwt-of-u1' } }));
    for (const respond of [...answers, async () => Promise.reject(new TypeError('failed: jwt-of-u1 unit-test-key-service-secret'))]) {
      vi.stubGlobal('fetch', vi.fn(respond));
      await fetchCredentials(ask).catch((e: Error) => said.push(e.message));
    }
    expect(said).toHaveLength(5);
    expect(JSON.stringify([lines, said])).not.toMatch(/jwt-of-u1|key-service-secret/);
  });
});

describe('proxyMeExchanges', () => {
  it('forwards the caller bearer to auth /api/v1/me/exchanges and passes status+body through', async () => {
    const { proxyMeExchanges } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () =>
      makeResponse({ status: 200, body: [{ id: 'a1', exchange: 'bingx' }] }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await proxyMeExchanges({ bearer: 'JWT_ABC', method: 'GET' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: 'a1', exchange: 'bingx' }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://auth.test/api/v1/me/exchanges');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer JWT_ABC');
    // The user plane must NEVER carry the internal secret.
    expect((init.headers as Record<string, string>)['X-Internal-Secret']).toBeUndefined();
  });

  it('appends subPath and serializes a JSON body on POST', async () => {
    const { proxyMeExchanges } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () => makeResponse({ status: 201, body: { id: 'g1' } }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await proxyMeExchanges({
      bearer: 'JWT', method: 'POST', subPath: '/cred-1/grants', body: { grantee_email: 'x@y.z', access_level: 'read' },
    });

    expect(res.status).toBe(201);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://auth.test/api/v1/me/exchanges/cred-1/grants');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ grantee_email: 'x@y.z', access_level: 'read' });
  });

  it('forwards PATCH updates without the internal secret', async () => {
    const { proxyMeExchanges } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async () => makeResponse({ status: 200, body: { id: 'cred-1', label: 'updated' } }));
    vi.stubGlobal('fetch', fetchMock);

    await proxyMeExchanges({
      bearer: 'JWT', method: 'PATCH', subPath: '/cred-1', body: { label: 'updated', read_only: true },
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://auth.test/api/v1/me/exchanges/cred-1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ label: 'updated', read_only: true });
    expect((init.headers as Record<string, string>)['X-Internal-Secret']).toBeUndefined();
  });

  it('returns 503 when auth is unreachable', async () => {
    const { proxyMeExchanges } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    const res = await proxyMeExchanges({ bearer: 'JWT', method: 'GET' });
    expect(res.status).toBe(503);
  });

  it('synthesizes an error body when auth returns non-JSON', async () => {
    const { proxyMeExchanges } = await importFresh(SECRET_ENV);
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 502, body: null, nonJson: '<html>err</html>' })));
    const res = await proxyMeExchanges({ bearer: 'JWT', method: 'GET' });
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ error: expect.any(String) });
  });
});

describe('proxyMeExchanges timeout (#98)', () => {
  it('passes a timeout signal and answers 503 when auth times out', async () => {
    const { proxyMeExchanges } = await importFresh(SECRET_ENV);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = await proxyMeExchanges({ bearer: 'JWT', method: 'GET' });
    expect(res).toEqual({ status: 503, body: { error: 'auth service is unreachable' } });
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });
});
