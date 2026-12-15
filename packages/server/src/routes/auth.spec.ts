import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  process.env.ALLOW_REGISTRATION = 'true';
  return {
    rows: [] as Array<Record<string, unknown>>,
    verifyPassword: vi.fn(),
    createSession: vi.fn(),
    createDefaultDashboard: vi.fn(),
    transaction: vi.fn(),
  };
});

vi.mock('../db', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => mocks.rows }) }) }),
    transaction: (fn: (tx: unknown) => Promise<unknown>) => mocks.transaction(fn),
  },
}));

vi.mock('../services/auth', () => ({
  hashPassword: vi.fn(async () => 'hash'),
  verifyPassword: (...args: unknown[]) => mocks.verifyPassword(...args),
  createSession: (...args: unknown[]) => mocks.createSession(...args),
  validateSession: vi.fn(),
  deleteSession: vi.fn(),
}));

vi.mock('../services/defaultDashboard', () => ({
  createDefaultDashboard: (...args: unknown[]) => mocks.createDefaultDashboard(...args),
}));

const { authRoutes } = await import('./auth');
const { resetLoginThrottle } = await import('../services/loginThrottle');

const USER = { id: 'u1', email: 'trader@example.com', name: 'T', passwordHash: 'hash' };

function login(email: string, password: string, ip = '198.51.100.1') {
  return authRoutes.handle(
    new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': ip },
      body: JSON.stringify({ email, password }),
    }),
  );
}

beforeEach(() => {
  resetLoginThrottle();
  mocks.rows = [USER];
  mocks.verifyPassword.mockReset();
  mocks.verifyPassword.mockImplementation(async (password: string) => password === 'right');
  mocks.createSession.mockReset();
  mocks.createSession.mockResolvedValue('session-token');
});

describe('POST /api/auth/login throttle', () => {
  it('locks an email after 10 failures and skips bcrypt while locked', async () => {
    for (let i = 0; i < 10; i++) expect((await login(USER.email, 'wrong')).status).toBe(401);
    mocks.verifyPassword.mockClear();

    const res = await login(USER.email, 'right');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('900');
    expect(mocks.verifyPassword).not.toHaveBeenCalled();
  });

  it('locks an unknown email the same way, so a lock does not reveal an account', async () => {
    mocks.rows = [];
    for (let i = 0; i < 10; i++) expect((await login('nobody@example.com', 'x')).status).toBe(401);
    expect((await login('nobody@example.com', 'x')).status).toBe(429);
  });

  it('matches the email case-insensitively', async () => {
    for (let i = 0; i < 10; i++) await login('Trader@Example.com', 'wrong');
    expect((await login('trader@example.com', 'right')).status).toBe(429);
  });

  it('a successful login clears the email counter', async () => {
    for (let i = 0; i < 9; i++) await login(USER.email, 'wrong');
    expect((await login(USER.email, 'right')).status).toBe(200);
    for (let i = 0; i < 9; i++) expect((await login(USER.email, 'wrong')).status).toBe(401);
  });

  it('locks one IP after 30 failures across many emails, not other IPs', async () => {
    mocks.rows = [];
    for (let i = 0; i < 30; i++) await login(`user${i}@example.com`, 'x', '198.51.100.66');
    expect((await login('fresh@example.com', 'x', '198.51.100.66')).status).toBe(429);
    expect((await login('fresh@example.com', 'x', '198.51.100.67')).status).toBe(401);
  });
});

describe('POST /api/auth/register provisioning (#92)', () => {
  const NEW_USER = { id: 'u2', email: 'new@example.com', name: null };
  const tx = {
    insert: () => ({ values: () => ({ returning: async () => [NEW_USER] }) }),
  };

  function register(email = 'New@Example.com') {
    return authRoutes.handle(
      new Request('http://localhost/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'secret-1' }),
      }),
    );
  }

  beforeEach(() => {
    mocks.rows = [];
    mocks.createDefaultDashboard.mockReset();
    mocks.createDefaultDashboard.mockResolvedValue({});
    mocks.transaction.mockReset();
    mocks.transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
  });

  it('creates the user, session and workspace inside one transaction', async () => {
    const res = await register();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: NEW_USER, token: 'session-token' });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.createSession).toHaveBeenCalledWith(tx, 'u2');
    expect(mocks.createDefaultDashboard).toHaveBeenCalledWith('u2', tx);
  });

  it('fails the request when provisioning fails, so the transaction rolls back', async () => {
    mocks.createDefaultDashboard.mockRejectedValue(new Error('insert widgets failed'));
    const res = await register();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json().catch(() => ({})))).not.toContain('session-token');
  });

  it('answers 409 when a concurrent registration wins the unique index', async () => {
    mocks.transaction.mockRejectedValue(Object.assign(new Error('Failed query'), { cause: { code: '23505' } }));
    const res = await register();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Email already registered' });
  });
});
