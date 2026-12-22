import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the root auth gate (the onBeforeHandle wired in src/index.ts).
 * Collaborators are mocked: validateSession (local sessions), getSsoUserFromToken
 * (SSO JWTs), matchesApiToken (server-to-server token). We assert the skip paths,
 * the 401/403 rejections, and — the point of the gate's identity minting — that
 * exactly the session/SSO paths record a RequestIdentity on the request.
 */

const validateSessionMock = vi.fn();
vi.mock('../services/auth', () => ({
  validateSession: (...args: unknown[]) => validateSessionMock(...args),
}));

const ssoMock = vi.fn();
vi.mock('../services/ssoAuth', () => ({
  getSsoUserFromToken: (...args: unknown[]) => ssoMock(...args),
}));

const apiTokenMock = vi.fn();
vi.mock('../services/apiToken', () => ({
  matchesApiToken: (...args: unknown[]) => apiTokenMock(...args),
}));

vi.mock('../db', () => ({ repos: {} }));

const { apiErrorSchema } = await import('@profitmaker/types/contract');
const { authGate } = await import('./authGate');
const { initPageToken } = await import('../local');
const { peekRequestIdentity } = await import('../modules/requestIdentity');

/** Run the gate against a synthetic request; returns result + the request (to peek identity). */
async function gate(path: string, headers: Record<string, string> = {}) {
  const request = new Request(`http://localhost${path}`, { headers });
  const set: { status?: number | string } = {};
  const result = await authGate({ request, set });
  return { result, set, request };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiTokenMock.mockReturnValue(false);
  validateSessionMock.mockResolvedValue(null);
  ssoMock.mockResolvedValue(null);
});

describe('skip paths', () => {
  it('lets /health, /api/auth/*, and non-API paths through untouched', async () => {
    for (const path of ['/health', '/health/egress-ip', '/api/auth/login', '/', '/favicon.ico']) {
      const { result, set } = await gate(path);
      expect(result, path).toBeUndefined();
      expect(set.status, path).toBeUndefined();
    }
    expect(validateSessionMock).not.toHaveBeenCalled();
    expect(ssoMock).not.toHaveBeenCalled();
  });
});

describe('rejections', () => {
  it('returns 401 when no bearer token is presented', async () => {
    const { result, set, request } = await gate('/api/v2/runtime');
    expect(set.status).toBe(401);
    expect(apiErrorSchema.parse(result).error).toMatchObject({ code: 'UNAUTHORIZED', message: 'Access token required', retryable: false });
    expect(peekRequestIdentity(request)).toBeUndefined();
  });

  it('returns 403 for a token no resolver accepts', async () => {
    const { result, set, request } = await gate('/api/v2/runtime', {
      authorization: 'Bearer nope',
    });
    expect(set.status).toBe(403);
    expect(apiErrorSchema.parse(result).error).toMatchObject({ code: 'FORBIDDEN', message: 'Invalid token', retryable: false });
    expect(peekRequestIdentity(request)).toBeUndefined();
  });

  it('answers a plain string outside /api/v2', async () => {
    const none = await gate('/api/modules');
    expect(none.set.status).toBe(401);
    expect(none.result).toEqual({ error: 'Access token required' });
    const bad = await gate('/api/modules', { authorization: 'Bearer nope' });
    expect(bad.set.status).toBe(403);
    expect(bad.result).toEqual({ error: 'Invalid token' });
  });
});

describe('API_TOKEN (server-to-server)', () => {
  it('passes through but records no identity', async () => {
    apiTokenMock.mockReturnValue(true);
    const { result, set, request } = await gate('/api/v2/runtime', {
      authorization: 'Bearer srv-token',
    });
    expect(result).toBeUndefined();
    expect(set.status).toBeUndefined();
    expect(peekRequestIdentity(request)).toBeUndefined();
    expect(validateSessionMock).not.toHaveBeenCalled();
    expect(ssoMock).not.toHaveBeenCalled();
  });
});

describe('local session token', () => {
  it('passes through and records {userId, authUserId: null, roles: null}', async () => {
    validateSessionMock.mockResolvedValue({ id: 'u-1', email: 'a@b.c', name: null });
    const { result, set, request } = await gate('/api/v2/runtime', {
      authorization: 'Bearer session-token',
    });
    expect(result).toBeUndefined();
    expect(set.status).toBeUndefined();
    expect(validateSessionMock).toHaveBeenCalledWith('session-token');
    // A local session has no auth-service roles — null, never absent.
    expect(peekRequestIdentity(request)).toEqual({ userId: 'u-1', authUserId: null, roles: null });
  });
});

describe('SSO JWT', () => {
  it('passes through and records {userId, authUserId, roles}', async () => {
    ssoMock.mockResolvedValue({
      authUserId: 'auth-1',
      id: 'u-2',
      email: 'x@y.z',
      name: 'X',
      roles: { profitmaker: 'admin' },
    });
    const { result, set, request } = await gate('/api/v2/runtime', {
      authorization: 'Bearer sso.jwt.token',
    });
    expect(result).toBeUndefined();
    expect(set.status).toBeUndefined();
    expect(peekRequestIdentity(request)).toEqual({
      userId: 'u-2',
      authUserId: 'auth-1',
      roles: { profitmaker: 'admin' },
    });
  });
});


describe('local page token', () => {
  it('lets a local install\'s page token through without minting an identity, and nothing else that looks like it', async () => {
    initPageToken({ PROFITMAKER_PAGE_TOKEN: 'q'.repeat(64) }, true);
    const ok = await gate('/api/v2/commands/accounts.list', { authorization: `Bearer ${'q'.repeat(64)}` });
    expect(ok.result).toBeUndefined();
    expect(peekRequestIdentity(ok.request)).toBeUndefined();
    const bad = await gate('/api/v2/commands/accounts.list', { authorization: `Bearer ${'q'.repeat(63)}r` });
    expect(bad.set.status).toBe(403);
    initPageToken({}, false);
    const off = await gate('/api/v2/commands/accounts.list', { authorization: `Bearer ${'q'.repeat(64)}` });
    expect(off.set.status).toBe(403);
  });
});
